package io.mywallet.uihome.home.views.header.seasonal

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.BlendMode
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import android.view.Choreographer
import android.view.MotionEvent
import android.view.Surface
import android.view.View
import android.view.WindowManager
import androidx.core.graphics.withClip
import androidx.core.graphics.withSave
import io.mywallet.app_air.uicomponents.helpers.HapticType
import io.mywallet.app_air.uicomponents.helpers.Haptics
import io.mywallet.app_air.walletbasecontext.DEBUG_MODE
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.helpers.DevicePerformanceClassifier
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.uihome.R
import io.mywallet.uihome.home.views.header.seasonal.GarlandSimulation.Companion.BULB_SCALE
import io.mywallet.uihome.home.views.header.seasonal.GarlandSimulation.Feedback
import java.nio.ByteBuffer
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin

/**
 * The New Year garland over the card: glass bulbs on a wire that the finger, gravity, shakes and the card's tilt move.
 * The bulbs light the card under them and hang over its surface, so a tilted card shifts them against their shadows.
 * It draws in card units, 378 to the card width. Touches away from the bulbs, the wire and the box pass to the card
 * under it. It stands still and lit while the power saver is on and on a weak device, as with animations off.
 */
class NewYearGarlandView(context: Context) :
    View(context),
    Choreographer.FrameCallback,
    SensorEventListener,
    WalletCore.EventObserver {

    private class Sprite(val x: Int, val y: Int, val width: Int, val height: Int) {
        val source = Rect(x, y, x + width, y + height)
        val unitWidth = width / ATLAS_SCALE
        val unitHeight = height / ATLAS_SCALE
    }

    companion object {
        // Down to the halos of the lowest bulbs, which the view draws without parents clipping it
        private const val VIEW_HEIGHT = 86f

        // The sprite atlas holds 4 px per card unit
        private const val ATLAS_SCALE = 4f
        private const val BULB_SPRITE_WIDTH = 80
        private const val BULB_SPRITE_HEIGHT = 128
        private val BULB_OFF_SPRITES = Array(GarlandSimulation.PALETTE_SIZE) {
            Sprite(it * BULB_SPRITE_WIDTH, 0, BULB_SPRITE_WIDTH, BULB_SPRITE_HEIGHT)
        }
        private val BULB_ON_SPRITES = Array(GarlandSimulation.PALETTE_SIZE) {
            Sprite(
                it * BULB_SPRITE_WIDTH,
                BULB_SPRITE_HEIGHT,
                BULB_SPRITE_WIDTH,
                BULB_SPRITE_HEIGHT
            )
        }
        private const val BULB_ANCHOR_X = 40 / ATLAS_SCALE
        private const val BULB_ANCHOR_Y = 12 / ATLAS_SCALE
        private const val BULB_BOTTOM = BULB_SPRITE_HEIGHT / ATLAS_SCALE - BULB_ANCHOR_Y
        private val BULB_SHADOW_SPRITE = Sprite(0, 256, 116, 164)
        private const val BULB_SHADOW_ANCHOR_X = 58 / ATLAS_SCALE
        private const val BULB_SHADOW_ANCHOR_Y = 30 / ATLAS_SCALE
        private val BOX_SPRITE = Sprite(116, 256, 88, 64)
        private val BOX_SHADOW_SPRITE = Sprite(204, 256, 136, 112)

        private const val OPAQUE = 255
        private const val MIN_WEIGHT = 0.01f
        private const val MIN_INTENSITY = 0.01f
        private const val CARD_HEIGHT = 238f

        // Heights over the card, which set how far a part shifts when the card tilts
        private const val WIRE_Z = 6f
        private const val SOCKET_Z = 7f
        private const val GLASS_Z = 10f
        private const val BOX_Z = 4f
        private const val PARALLAX = 0.45f
        private const val SHADOW_TILT = 0.12f
        private const val PERSPECTIVE_SCALE = 0.004f

        // From the socket top down the bulb axis
        private const val GLASS_CENTER = 15.5f
        private const val FILAMENT_Y = 13f

        // Light of a small source falls off steeply near it and leaves a long faint tail
        private const val HALO_RADIUS = 34f
        private const val HALO_ALPHA = 0.9f
        private val HALO_STOPS = floatArrayOf(0f, 0.06f, 0.12f, 0.25f, 0.45f, 0.7f, 1f)
        private val HALO_SHARES = floatArrayOf(1f, 0.85f, 0.55f, 0.25f, 0.09f, 0.03f, 0f)
        private val HALO_WHITES = floatArrayOf(0.55f, 0.35f, 0.15f, 0f, 0f, 0f, 0f)
        private const val POOL_X = 1.5f * BULB_SCALE
        private const val POOL_Y = 5f * BULB_SCALE
        private const val POOL_RADIUS_X = 20f * BULB_SCALE
        private const val POOL_RADIUS_Y = 13f * BULB_SCALE
        private const val POOL_ALPHA = 0.45f
        private val POOL_STOPS = floatArrayOf(0f, 0.5f, 1f)
        private val POOL_SHARES = floatArrayOf(1f, 1f / 3, 0f)
        private const val FILAMENT_RADIUS = 5f
        private const val FILAMENT_ALPHA = 0.9f
        private val FILAMENT_STOPS = floatArrayOf(0f, 0.35f, 1f)
        private val FILAMENT_SHARES = floatArrayOf(1f, 0.45f, 0f)
        private val FILAMENT_WHITES = floatArrayOf(0.85f, 0.4f, 0f)
        private const val LIGHT_CARD_HALO = 0.7f
        private const val LIGHT_CARD_POOL = 1.3f

        // Shares of each light pass by the palette: the warm white of the retro mode keeps its
        // cream glass, a halo with more white in it and a bright filament, so it glows white and
        // yellow without turning red
        private val GLASS_TINTS = floatArrayOf(1f, 1f, 1f, 1f, 1f, 0.45f)
        private val HALO_WHITE_SHARES = floatArrayOf(1f, 1f, 1f, 1f, 1f, 0.2f)
        private val FILAMENT_SHARES_BY_COLOR = floatArrayOf(1f, 1f, 1f, 1f, 1f, 0.35f)

        // The color of the lit glass over its sprite, or the bulbs look pastel on a dark card
        private const val GLASS_RADIUS_X = 7.1f
        private const val GLASS_RADIUS_Y = 9.8f
        private val TINT_STOPS = floatArrayOf(0f, 0.55f, 0.9f, 1f)
        private val TINT_SHARES = floatArrayOf(0.15f, 0.55f, 0.6f, 0f)
        private const val GLINT_X = 0.6f
        private const val GLINT_Y = 18.6f
        private const val GLINT_RADIUS = 1.1f
        private const val GLINT_ALPHA = 0.35f
        private const val GLINT_TILT = 0.8f
        private const val MASK_SIZE = 128
        private const val SMALL_MASK_SIZE = 32

        private const val DEGREES_PER_RADIAN = (180 / PI).toFloat()

        private const val CAP_LENGTH = 2.2f
        private const val CAP_WIDTH = 1.6f

        // A lifted bulb comes closer, grows and refracts the card behind it like a glass loupe
        private const val LIFT_SOCKET_Z = 5f
        private const val LIFT_GLASS_Z = 10f
        private const val LIFT_SCALE = 2f
        private const val LIFT_SHADOW_ALPHA = 0.3f
        private const val LIFT_SHADOW_SHIFT = 0.8f
        private const val LIFT_SHADOW_SCALE = 0.25f

        // A lifted bulb's glass keeps this much of its sprite over the lens, as a tint, and its filament dims
        private const val LENS_GLASS_ALPHA = 0.08f
        private const val LENS_FILAMENT_DIM = 0.4f
        private const val LENS_MAGNIFICATION = 4f

        // The largest shift of a sample along each of the bulb's axes, in bulb units
        private const val LENS_MAX_SHIFT = 10f
        private const val LENS_EXTENT = 21f
        private const val SOCKET_LENGTH = 5.5f
        private const val MIN_LIFT = 0.01f

        // As a glass ball: a sample for a point p comes from c + (p - c) * m(r), magnified 2.3 times in the middle,
        // back to 1 at 0.8 of the way to the rim and squeezed at the rim, the squeeze fading out past it over 0.15
        // of the radius so the sprite's own edge shows no seam
        private const val LENS_SHADER = """
            uniform shader card;
            uniform float2 center;
            uniform float2 axis;
            uniform float2 radii;
            uniform float maxShift;
            uniform float strength;
            uniform float magnification;

            half4 main(float2 p) {
                float2 d = p - center;
                float2 across = float2(axis.y, -axis.x);
                float r = length(float2(dot(d, across) / radii.x, dot(d, axis) / radii.y));
                float m;
                if (r < 0.8) {
                    m = 1.0 / magnification +
                        (1.0 - 1.0 / magnification) * smoothstep(0.0, 1.0, r / 0.8);
                } else if (r < 1.0) {
                    m = 1.0 + 0.8 * smoothstep(0.0, 1.0, (r - 0.8) / 0.2);
                } else {
                    m = 1.0 + 0.8 * (1.0 - smoothstep(0.0, 1.0, (r - 1.0) / 0.15));
                }
                float2 shift = d * (mix(1.0, m, strength) - 1.0);
                float alongAcross = clamp(dot(shift, across), -maxShift, maxShift);
                float alongAxis = clamp(dot(shift, axis), -maxShift, maxShift);
                return card.eval(p + across * alongAcross + axis * alongAxis);
            }
        """

        private const val BULB_SHADOW_X = 1.5f
        private const val BULB_SHADOW_Y = 3.2f
        private const val BOX_SHADOW_X = 1.5f
        private const val BOX_SHADOW_Y = 3.5f
        private const val BOX_PRESS_SCALE = 0.05f
        private const val LED_X = 4.2f
        private const val LED_Y = -1.6f
        private const val LED_RADIUS = 1f
        private const val LED_GLOW_RADIUS = 4.5f
        private const val LED_OFF_COLOR = 0xFF2B2B2B.toInt()
        private const val WIRE_COLOR = 0xFF12201A.toInt()
        private const val WIRE_WIDTH = 1.6f
        private const val WIRE_SHINE_COLOR = 0x40FFFFFF
        private const val WIRE_SHINE_WIDTH = 0.55f
        private const val WIRE_SHINE_X = -0.25f
        private const val WIRE_SHINE_Y = -0.35f
        private val WIRE_SHINE_DASH = floatArrayOf(1.4f, 1.9f)

        // A torn end of the wire shows its copper core
        private const val CORE_COLOR = 0xFFD08A4A.toInt()
        private const val CORE_LENGTH = 1.3f
        private const val CORE_WIDTH = 0.7f

        // A spark is a bright dot in a soft halo with a tail along its flight, white-hot when born and orange as it
        // cools
        private val SPARK_HOT_COLOR = floatArrayOf(1f, 1f, 0.9f)
        private val SPARK_COOL_COLOR = floatArrayOf(1f, 0.7f, 0.25f)
        private const val SPARK_RADIUS = 1.5f
        private const val SPARK_HALO_RADIUS = 4.5f
        private const val SPARK_HALO_ALPHA = 0.4f
        private const val SPARK_TAIL = 0.045f
        private const val SPARK_TAIL_WIDTH = 1f
        private const val SPARK_TAIL_ALPHA = 0.8f

        // The flash where sparks fly from turns from white-hot in the middle to orange at a share of its radius
        private const val SPARK_FLASH_STOP = 0.4f
        private const val SPARK_FLASH_STOP_ALPHA = 0.35f

        private const val MIN_FRAME_INTERVAL_NANOS = 16_666_667L
        private const val HIDDEN_CHECK_MS = 500L

        // A garland at rest only twinkles, so it draws less often, and less again in the steady mode
        private const val IDLE_FRAME_MS = 33L
        private const val STEADY_IDLE_FRAME_MS = 66L

        // What the lens reads while no card image is captured, so the compiled shader keeps no old image alive
        private val EMPTY_SHADER = LinearGradient(
            0f,
            0f,
            1f,
            0f,
            Color.TRANSPARENT,
            Color.TRANSPARENT,
            Shader.TileMode.CLAMP
        )
        private const val NANOS_PER_SECOND = 1_000_000_000f
        private const val SENSOR_DELAY_US = 16_667
        private const val CLINK_INTERVAL_MS = 60L

        private var atlas: Bitmap? = null

        // Each gradient with a whitened core splits into the light's own color and the white added to it
        private val haloColorMask by lazy {
            createRadialMask(MASK_SIZE) {
                gradient(HALO_STOPS, HALO_SHARES, HALO_WHITES, it, false)
            }
        }
        private val haloWhiteMask by lazy {
            createRadialMask(MASK_SIZE) {
                gradient(HALO_STOPS, HALO_SHARES, HALO_WHITES, it, true)
            }
        }
        private val poolMask by lazy {
            createRadialMask(MASK_SIZE) { interpolate(POOL_STOPS, POOL_SHARES, it) }
        }
        private val filamentColorMask by lazy {
            createRadialMask(SMALL_MASK_SIZE) {
                gradient(FILAMENT_STOPS, FILAMENT_SHARES, FILAMENT_WHITES, it, false)
            }
        }
        private val filamentWhiteMask by lazy {
            createRadialMask(SMALL_MASK_SIZE) {
                gradient(FILAMENT_STOPS, FILAMENT_SHARES, FILAMENT_WHITES, it, true)
            }
        }
        private val fadeMask by lazy { createRadialMask(SMALL_MASK_SIZE) { 1 - it } }
        private val tintMask by lazy {
            createRadialMask(SMALL_MASK_SIZE) { interpolate(TINT_STOPS, TINT_SHARES, it) }
        }
        private val sparkFlashHotMask by lazy {
            createRadialMask(MASK_SIZE) { sparkFlashShare(it, true) }
        }
        private val sparkFlashCoolMask by lazy {
            createRadialMask(MASK_SIZE) { sparkFlashShare(it, false) }
        }

        // An alpha mask, which `drawBitmap` fills with the paint's color
        private fun createRadialMask(size: Int, alphaAt: (Float) -> Float): Bitmap {
            val bytes = ByteArray(size * size)
            val center = size / 2f
            for (row in 0 until size) {
                for (column in 0 until size) {
                    val distance = hypot(column + 0.5f - center, row + 0.5f - center) / center
                    bytes[row * size + column] =
                        (alphaAt(distance).coerceIn(0f, 1f) * OPAQUE + 0.5f).toInt().toByte()
                }
            }
            return Bitmap.createBitmap(size, size, Bitmap.Config.ALPHA_8).apply {
                copyPixelsFromBuffer(ByteBuffer.wrap(bytes))
            }
        }

        // The alpha of a gradient from the hot color to the cool one at the stop and on to nothing at the edge,
        // split between the two colors
        private fun sparkFlashShare(t: Float, isHot: Boolean): Float {
            if (t >= SPARK_FLASH_STOP) {
                return if (isHot) 0f else SPARK_FLASH_STOP_ALPHA * (1 - t) / (1 - SPARK_FLASH_STOP)
            }
            val cool = t / SPARK_FLASH_STOP
            val alpha = 1 - (1 - SPARK_FLASH_STOP_ALPHA) * cool
            return alpha * if (isHot) 1 - cool else cool
        }

        // Linear between the stops, as a gradient with these color stops
        private fun interpolate(stops: FloatArray, values: FloatArray, t: Float): Float {
            if (t >= stops.last()) return values.last()
            var i = 1
            while (stops[i] < t) i++
            val from = stops[i - 1]
            return values[i - 1] + (values[i] - values[i - 1]) * (t - from) / (stops[i] - from)
        }

        // A color whitened by `white` adds its alpha times `1 - white` of the color and times `white` of white
        private fun gradient(
            stops: FloatArray,
            shares: FloatArray,
            whites: FloatArray,
            t: Float,
            isWhite: Boolean
        ): Float {
            val white = interpolate(stops, whites, t)
            return interpolate(stops, shares, t) * if (isWhite) white else 1 - white
        }
    }

    private val simulation = GarlandSimulation()
    private val atlasBitmap = atlas ?: BitmapFactory.decodeResource(
        resources,
        R.drawable.img_newyear_garland_sprites,
        BitmapFactory.Options().apply { inScaled = false }
    ).also { atlas = it }
    private val spritePaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
    private val glowPaint = Paint(Paint.FILTER_BITMAP_FLAG)

    // Light adds up on the card and on itself
    private val lightPaint = Paint(Paint.FILTER_BITMAP_FLAG).addingLight()
    private val sparkTailPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeWidth = SPARK_TAIL_WIDTH
    }.addingLight()
    private val sparkDotPaint = Paint(Paint.ANTI_ALIAS_FLAG).addingLight()
    private val ledPaint = Paint(Paint.ANTI_ALIAS_FLAG)

    // Draws the refracted card only where the silhouette of the glass is already in the layer: a
    // mask drawn over the card would leave the card's corners around the sprite
    private val lensPaint = Paint(Paint.FILTER_BITMAP_FLAG).apply {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            blendMode = BlendMode.SRC_IN
        } else {
            xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC_IN)
        }
    }
    private val lensMaskPaint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val lensMatrix = Matrix()
    private val wirePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
        color = WIRE_COLOR
        strokeWidth = WIRE_WIDTH
    }
    private val wireShinePaint = Paint(wirePaint).apply {
        color = WIRE_SHINE_COLOR
        strokeWidth = WIRE_SHINE_WIDTH
        pathEffect = DashPathEffect(WIRE_SHINE_DASH, 0f)
    }
    private val corePaint = Paint(wirePaint).apply {
        color = CORE_COLOR
        strokeWidth = CORE_WIDTH
    }
    private val capPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = WIRE_COLOR }
    private val capShinePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = WIRE_SHINE_COLOR }
    private val wirePath = Path()
    private val bulbColor = FloatArray(3)
    private val sparkColor = FloatArray(3)
    private val point = FloatArray(2)
    private val destination = RectF()
    private val capRect = RectF(-CAP_LENGTH / 2, -CAP_WIDTH / 2, CAP_LENGTH / 2, CAP_WIDTH / 2)
    private val capShineRect = RectF(
        -CAP_LENGTH / 2 + WIRE_SHINE_WIDTH,
        -WIRE_SHINE_WIDTH / 2,
        CAP_LENGTH / 2 - WIRE_SHINE_WIDTH,
        WIRE_SHINE_WIDTH / 2
    )
    private val visibleRect = Rect()
    private val sensorManager = context.getSystemService(Context.SENSOR_SERVICE) as? SensorManager

    // The window fixes its configuration as it attaches, so its display keeps telling the rotation of that moment. The
    // application's display tells the current one, as for the card tilt.
    private val windowManager =
        context.applicationContext.getSystemService(Context.WINDOW_SERVICE) as? WindowManager
    private var isFrameScheduled = false
    private var areSensorsOn = false
    private var lastFrameNanos = 0L
    private var lastDrawnFrameNanos = 0L
    private var vsyncNanos = MIN_FRAME_INTERVAL_NANOS

    // Whether the garland at rest draws only now and then, or not at all, until something moves it
    private var isResting = false
    private var lastClinkAt = 0L
    private var pointerId = MotionEvent.INVALID_POINTER_ID
    private var cardTiltX = 0f
    private var cardTiltY = 0f

    // The card behind a lifted bulb, captured once as it rises
    private var cardImage: Bitmap? = null
    private var lensShader: Shader? = null

    // The lens shader of Android 13 and later, compiled once
    private var runtimeLens: Shader? = null
    private var isCardImageRequested = false

    /** Captures the card under the garland, without it, for the glass of a lifted bulb to refract */
    var captureCard: (((Bitmap?) -> Unit) -> Unit)? = null

    // The tilt for the frame being drawn
    private var tiltX = 0f
    private var tiltY = 0f

    /**
     * Whether the card under the garland is light: the light then adds up in a layer of its own that lies over the
     * card as a tint, since adding it to a light card would only wash it out
     */
    var isOnLightCard = false
        set(value) {
            if (field == value) return
            field = value
            invalidate()
        }

    /** Whether the card stops the garland where it is, while it can't be seen: no frames and no sensors */
    var isPaused = false
        set(value) {
            if (field == value) return
            field = value
            if (value) {
                Choreographer.getInstance().removeFrameCallback(this)
                isFrameScheduled = false
                setSensorsOn(false)
                lastFrameNanos = 0L
            } else {
                wake()
            }
        }

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        simulation.onFeedback = ::playFeedback
        simulation.startSweep()
    }

    private val powerManager = context.getSystemService(PowerManager::class.java)

    // Read on attach and on each change of the power saver rather than on every frame
    private var isPowerSaving = false

    private val isMoving: Boolean
        get() = WGlobalStorage.getAreAnimationsActive() && areSystemAnimationsOn &&
            !isPowerSaving && !DevicePerformanceClassifier.isLowClass

    // Debug builds stand still while system animations are off, to keep E2E runs fast
    private val areSystemAnimationsOn: Boolean
        get() = !DEBUG_MODE || Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
            ValueAnimator.areAnimatorsEnabled()

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val width = MeasureSpec.getSize(widthMeasureSpec)
        setMeasuredDimension(width, (width * VIEW_HEIGHT / GarlandSimulation.CARD_WIDTH).toInt())
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        WalletCore.registerObserver(this)
        isPowerSaving = powerManager?.isPowerSaveMode == true
        vsyncNanos = (NANOS_PER_SECOND / (display?.refreshRate ?: 60f)).toLong()
        if (!isMoving) simulation.lightUp()
        wake()
    }

    override fun onDetachedFromWindow() {
        super.onDetachedFromWindow()
        WalletCore.unregisterObserver(this)
        Choreographer.getInstance().removeFrameCallback(this)
        isFrameScheduled = false
        setSensorsOn(false)
        simulation.pointerCancel()
        // A parent sends a cancel only to its own touch targets, and the card hands touches to the garland directly
        pointerId = MotionEvent.INVALID_POINTER_ID
        releaseCardImage()
    }

    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(visibility)
        if (visibility == VISIBLE) wake()
    }

    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        if (isVisible) wake()
    }

    // The power saver turning on stills the garland on its next frame, and turning off starts it again
    override fun onWalletEvent(walletEvent: WalletEvent) {
        if (walletEvent != WalletEvent.CardEffectsChanged) return
        isPowerSaving = powerManager?.isPowerSaveMode == true
        wake()
    }

    // Draws the next frame at once, also when the garland at rest waits for a later one
    private fun wake() {
        if (!isAttachedToWindow || isPaused) return
        isResting = false
        Choreographer.getInstance().removeFrameCallback(this)
        isFrameScheduled = false
        scheduleFrame(0L)
    }

    override fun doFrame(frameTimeNanos: Long) {
        isFrameScheduled = false
        if (!isAttachedToWindow || isPaused) return
        if (!isMoving) {
            simulation.lightUp()
            setSensorsOn(false)
            invalidate()
            return
        }
        // A hidden window starts the garland again as it shows
        if (windowVisibility != VISIBLE) {
            setSensorsOn(false)
            lastFrameNanos = 0L
            return
        }
        // A card on a page laid out beside the shown one counts as visible, so the visible rect decides
        if (!getGlobalVisibleRect(visibleRect)) {
            setSensorsOn(false)
            lastFrameNanos = 0L
            scheduleFrame(HIDDEN_CHECK_MS)
            return
        }
        setSensorsOn(true)
        // At most 60 frames a second, whatever the refresh rate
        if (frameTimeNanos - lastDrawnFrameNanos >= MIN_FRAME_INTERVAL_NANOS - vsyncNanos / 2) {
            val elapsedNanos = if (lastFrameNanos == 0L) 0L else frameTimeNanos - lastFrameNanos
            lastFrameNanos = frameTimeNanos
            lastDrawnFrameNanos = frameTimeNanos
            simulation.advance(elapsedNanos / NANOS_PER_SECOND)
            updateCardImage()
            invalidate()
            if (simulation.isAtRest) {
                isResting = true
                if (simulation.areLightsStatic) {
                    lastFrameNanos = 0L
                    return
                }
                val isSteady = simulation.mode == GarlandSimulation.Mode.STEADY
                scheduleFrame(if (isSteady) STEADY_IDLE_FRAME_MS else IDLE_FRAME_MS)
                return
            }
        }
        scheduleFrame(0L)
    }

    // The card behind is captured when a bulb starts to rise and let go once all have come down
    private fun updateCardImage() {
        if (!simulation.isLifted) {
            releaseCardImage()
            return
        }
        if (isCardImageRequested) return
        val capture = captureCard ?: return
        isCardImageRequested = true
        capture { bitmap ->
            if (!isCardImageRequested || bitmap == null) return@capture
            cardImage = bitmap
            prepareLens(bitmap)
        }
    }

    private fun prepareLens(bitmap: Bitmap) {
        val shader = BitmapShader(bitmap, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            lensShader = shader
            return
        }
        // The runtime shader copies the card shader as it is, so the card's scale goes in first
        val unitScale = width.coerceAtLeast(1) / GarlandSimulation.CARD_WIDTH
        lensMatrix.setScale(1 / unitScale, 1 / unitScale)
        shader.setLocalMatrix(lensMatrix)
        val lens = runtimeLens as? RuntimeShader
            ?: RuntimeShader(LENS_SHADER).also { runtimeLens = it }
        lens.setInputShader("card", shader)
        lensShader = lens
    }

    private fun releaseCardImage() {
        isCardImageRequested = false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            (runtimeLens as? RuntimeShader)?.setInputShader("card", EMPTY_SHADER)
        }
        lensShader = null
        cardImage = null
    }

    // The card image and the lens's scale follow the width
    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        if (w != oldw) releaseCardImage()
    }

    private fun scheduleFrame(delayMs: Long) {
        if (isFrameScheduled) return
        isFrameScheduled = true
        Choreographer.getInstance().postFrameCallbackDelayed(this, delayMs)
    }

    /** Whether every bulb hangs down on the card, see [GarlandSimulation.isHangingDown] */
    val isHangingDown: Boolean get() = simulation.isHangingDown

    /** Whether the garland holds the current touch */
    val isTouched: Boolean get() = pointerId != MotionEvent.INVALID_POINTER_ID

    /**
     * Whether a touch at this point of the view belongs to the garland: its bulbs, wire, box and
     * the strip along the bulbs. A garland that stands still reacts to nothing, so its touches go
     * to the card.
     */
    fun isGarlandAt(x: Float, y: Float): Boolean {
        if (!isMoving) return false
        val scale = GarlandSimulation.CARD_WIDTH / width.coerceAtLeast(1)
        return simulation.hitTest(x * scale, y * scale)
    }

    // Only touches on the bulbs, the wire, the box or the strip along the bulbs belong to the garland, the rest go
    // to the card under it
    override fun onTouchEvent(event: MotionEvent): Boolean {
        val scale = GarlandSimulation.CARD_WIDTH / width.coerceAtLeast(1)
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                // A touch whose end went elsewhere would keep the next one from taking hold
                if (pointerId != MotionEvent.INVALID_POINTER_ID) simulation.pointerCancel()
                pointerId = MotionEvent.INVALID_POINTER_ID
                if (!isGarlandAt(event.x, event.y)) return false
                pointerId = event.getPointerId(0)
                // A touch that took hold of the garland does not scroll the home screen or the cards
                parent?.requestDisallowInterceptTouchEvent(true)
                simulation.pointerDown(event.x * scale, event.y * scale)
                wake()
            }

            MotionEvent.ACTION_MOVE -> {
                val index = event.findPointerIndex(pointerId)
                if (index < 0) return true
                simulation.pointerMove(event.getX(index) * scale, event.getY(index) * scale)
            }

            MotionEvent.ACTION_UP -> {
                simulation.pointerUp()
                pointerId = MotionEvent.INVALID_POINTER_ID
                performClick()
            }

            MotionEvent.ACTION_CANCEL -> {
                simulation.pointerCancel()
                pointerId = MotionEvent.INVALID_POINTER_ID
            }
        }
        return true
    }

    /**
     * The direction of the card's press tilt in screen axes from -1 to 1: the side of the card that moves away from the
     * viewer. The next draw reads it, in the same frame as the card's projection.
     */
    fun setCardTilt(x: Float, y: Float) {
        if (cardTiltX == x && cardTiltY == y) return
        cardTiltX = x
        cardTiltY = y
        simulation.setCardTilt(x, y)
        invalidate()
        if (isResting) wake()
    }

    override fun performClick(): Boolean {
        super.performClick()
        return true
    }

    private fun playFeedback(kind: Feedback) {
        when (kind) {
            Feedback.TOGGLE -> Haptics.play(this, HapticType.SELECTION)

            Feedback.MODE, Feedback.SNAP, Feedback.BREAK ->
                Haptics.play(this, HapticType.TRANSITION)

            Feedback.TEAR -> Haptics.play(this, HapticType.LIGHT_TAP)

            Feedback.CLINK -> {
                val now = SystemClock.uptimeMillis()
                if (now - lastClinkAt < CLINK_INTERVAL_MS) return
                lastClinkAt = now
                Haptics.play(this, HapticType.LIGHT_TAP)
            }
        }
    }

    private fun setSensorsOn(isOn: Boolean) {
        if (areSensorsOn == isOn) return
        val manager = sensorManager ?: return
        areSensorsOn = isOn
        if (isOn) {
            manager.getDefaultSensor(Sensor.TYPE_GRAVITY)?.let {
                manager.registerListener(this, it, SENSOR_DELAY_US)
            }
            manager.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION)?.let {
                manager.registerListener(this, it, SENSOR_DELAY_US)
            }
        } else {
            manager.unregisterListener(this)
        }
    }

    // Sensors point `y` up and read gravity as the force that holds the device, opposite to the pull
    override fun onSensorChanged(event: SensorEvent) {
        val values = event.values
        val angle = when (windowManager?.defaultDisplay?.rotation) {
            Surface.ROTATION_90 -> PI.toFloat() / 2
            Surface.ROTATION_180 -> PI.toFloat()
            Surface.ROTATION_270 -> -PI.toFloat() / 2
            else -> 0f
        }
        val cos = cos(angle)
        val sin = sin(angle)
        when (event.sensor.type) {
            Sensor.TYPE_GRAVITY -> {
                val x = -values[0]
                val y = values[1]
                simulation.setGravity(x * cos + y * sin, -x * sin + y * cos, -values[2])
            }

            Sensor.TYPE_LINEAR_ACCELERATION -> {
                val x = values[0]
                val y = -values[1]
                simulation.setAcceleration(x * cos + y * sin, -x * sin + y * cos)
            }
        }
        if (isResting && !simulation.isAtRest) wake()
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (width == 0) return
        val unitScale = width / GarlandSimulation.CARD_WIDTH
        val isTilting = isMoving
        tiltX = if (isTilting) cardTiltX else 0f
        tiltY = if (isTilting) cardTiltY else 0f
        canvas.withSave {
            scale(unitScale, unitScale)
            drawBulbShadows(this)
            withSave {
                translate(
                    GarlandSimulation.BOX_X + BOX_SHADOW_X + tiltX * BOX_Z * SHADOW_TILT,
                    GarlandSimulation.BOX_Y + BOX_SHADOW_Y + tiltY * BOX_Z * SHADOW_TILT
                )
                rotate(GarlandSimulation.BOX_ANGLE_DEGREES)
                scale(BULB_SCALE, BULB_SCALE)
                drawSprite(
                    this,
                    BOX_SHADOW_SPRITE,
                    -BOX_SHADOW_SPRITE.unitWidth / 2,
                    -BOX_SHADOW_SPRITE.unitHeight / 2,
                    OPAQUE
                )
            }
            drawWire(this)
            drawBulbs(this)
            drawBox(this)

            // The light adds up over the card and the garland, and over a light card only within its own layer
            val lightLayer = if (isOnLightCard) saveLayer(null, null) else -1
            drawPools(this)
            drawHalos(this)
            drawFilaments(this)
            drawLed(this)
            drawSparks(this)
            if (lightLayer >= 0) restoreToCount(lightLayer)
        }
    }

    // A lifted bulb's shadow falls farther and wider, as its height over the card grows, and fainter
    private fun drawBulbShadows(canvas: Canvas) {
        for (b in 0 until GarlandSimulation.BULB_COUNT) {
            val presence = simulation.presence[simulation.ropeCount + b]
            if (presence == 0f) continue
            val lift = simulation.lift[b]
            val shift = 1 + lift * LIFT_SHADOW_SHIFT
            canvas.withSave {
                transformToBulb(
                    this,
                    b,
                    SHADOW_TILT,
                    BULB_SHADOW_X * shift,
                    BULB_SHADOW_Y * shift,
                    1 + lift * LIFT_SHADOW_SCALE
                )
                drawSprite(
                    this,
                    BULB_SHADOW_SPRITE,
                    -BULB_SHADOW_ANCHOR_X,
                    -BULB_SHADOW_ANCHOR_Y,
                    toAlpha((1 - lift * LIFT_SHADOW_ALPHA) * presence)
                )
            }
        }
    }

    // A torn wire is several pieces, each ending loose where it parted, and a piece that falls off fades away
    private fun drawWire(canvas: Canvas) {
        val x = simulation.x
        val y = simulation.y
        val last = simulation.ropeCount - 1
        val shiftX = tiltX * WIRE_Z * PARALLAX
        val shiftY = tiltY * WIRE_Z * PARALLAX
        val capDegrees = atan2(y[last] - y[last - 1], x[last] - x[last - 1]) * 180 / PI.toFloat()
        canvas.withSave {
            translate(shiftX, shiftY)
            var first = 0
            for (i in 0 until last) {
                if (!simulation.isLinkBroken(i)) continue
                drawWirePiece(this, first, i, shiftX, shiftY)
                first = i + 1
            }
            drawWirePiece(this, first, last, shiftX, shiftY)

            // The sealed end of the wire at the right corner
            withSave {
                translate(x[last], y[last])
                rotate(capDegrees)
                drawRoundRect(capRect, CAP_WIDTH / 2, CAP_WIDTH / 2, capPaint)
            }

            translate(WIRE_SHINE_X + x[last], WIRE_SHINE_Y + y[last])
            rotate(capDegrees)
            drawRect(capShineRect, capShinePaint)
        }
    }

    // The wire from rope node `first` to `last`, with its shine and the copper core at its torn ends
    private fun drawWirePiece(canvas: Canvas, first: Int, last: Int, shiftX: Float, shiftY: Float) {
        val presence = simulation.presence[first]
        if (presence == 0f) return
        val x = simulation.x
        val y = simulation.y
        wirePath.rewind()
        if (first == 0) {
            wirePath.moveTo(
                GarlandSimulation.BOX_X + tiltX * BOX_Z * PARALLAX - shiftX,
                GarlandSimulation.BOX_Y + tiltY * BOX_Z * PARALLAX - shiftY
            )
            wirePath.lineTo(x[0], y[0])
        } else {
            wirePath.moveTo(x[first], y[first])
        }
        addWireCurve(x, y, first, last)
        wirePaint.alpha = toAlpha(presence)
        corePaint.alpha = toAlpha(presence)
        wireShinePaint.alpha = (Color.alpha(WIRE_SHINE_COLOR) * presence).toInt()
        canvas.drawPath(wirePath, wirePaint)
        if (first > 0 && first < last) drawCore(canvas, first, first + 1)
        if (last < simulation.ropeCount - 1 && last > first) drawCore(canvas, last, last - 1)
        canvas.withSave {
            translate(WIRE_SHINE_X, WIRE_SHINE_Y)
            drawPath(wirePath, wireShinePaint)
        }
    }

    // Curves through the midpoints between rope nodes `from` to `to`, with the nodes as control points, from the path's
    // point at `from`
    private fun addWireCurve(x: FloatArray, y: FloatArray, from: Int, to: Int) {
        for (i in from + 1 until to) {
            wirePath.quadTo(x[i], y[i], (x[i] + x[i + 1]) / 2, (y[i] + y[i + 1]) / 2)
        }
        wirePath.lineTo(x[to], y[to])
    }

    // The copper core sticks out of a torn end along the wire's last link
    private fun drawCore(canvas: Canvas, end: Int, inner: Int) {
        val x = simulation.x
        val y = simulation.y
        val dx = x[end] - x[inner]
        val dy = y[end] - y[inner]
        val length = hypot(dx, dy).takeIf { it > 0f } ?: 1f
        canvas.drawLine(
            x[end],
            y[end],
            x[end] + dx / length * CORE_LENGTH,
            y[end] + dy / length * CORE_LENGTH,
            corePaint
        )
    }

    private fun drawBulbs(canvas: Canvas) {
        // The card shows through the bulb lifted the most; a hardware bitmap draws only on a hardware canvas
        val lensBulb = getLensBulb()
        val shader = lensShader?.takeIf { lensBulb >= 0 && canvas.isHardwareAccelerated }
        for (b in 0 until GarlandSimulation.BULB_COUNT) {
            val presence = simulation.presence[simulation.ropeCount + b]
            if (presence == 0f) continue
            val lift = simulation.lift[b]
            val bulbShader = shader?.takeIf { b == lensBulb }
            val hasLens = bulbShader != null
            if (bulbShader != null) drawLens(canvas, b, lift, bulbShader)
            canvas.withSave {
                transformToBulb(this, b, PARALLAX, 0f, 0f, 1f)
                val glassAlpha = if (hasLens) 1 - lift * (1 - LENS_GLASS_ALPHA) else 1f
                val level = simulation.intensity[b]
                if (glassAlpha < 1f) {
                    // The socket stays solid, while the glass over the lens keeps only a tint of the sprite
                    withClip(-BULB_ANCHOR_X, -BULB_ANCHOR_Y, BULB_ANCHOR_X, SOCKET_LENGTH) {
                        drawBulbLayers(this, b, level, presence)
                    }
                    withClip(-BULB_ANCHOR_X, SOCKET_LENGTH, BULB_ANCHOR_X, BULB_BOTTOM) {
                        drawBulbLayers(this, b, level, glassAlpha * presence)
                    }
                } else {
                    drawBulbLayers(this, b, level, presence)
                }
                // The colored glass over the lens lets the magnified card through
                if (level >= MIN_INTENSITY) {
                    drawTint(
                        this,
                        b,
                        level * simulation.shimmer[b] * glassAlpha * getShare(b, GLASS_TINTS)
                    )
                }

                // The glint stays where the light is while the card turns under it
                val glintX = GLINT_X - tiltX * GLINT_TILT
                val glintY = GLINT_Y - tiltY * GLINT_TILT
                glowPaint.color =
                    Color.argb(toAlpha(GLINT_ALPHA * presence), OPAQUE, OPAQUE, OPAQUE)
                destination.set(
                    glintX - GLINT_RADIUS,
                    glintY - GLINT_RADIUS,
                    glintX + GLINT_RADIUS,
                    glintY + GLINT_RADIUS
                )
                drawBitmap(fadeMask, null, destination, glowPaint)
            }
        }
    }

    private fun drawTint(canvas: Canvas, b: Int, level: Float) {
        setBulbColor(b)
        glowPaint.color = toColor(bulbColor, level)
        destination.set(
            -GLASS_RADIUS_X,
            GLASS_CENTER - GLASS_RADIUS_Y,
            GLASS_RADIUS_X,
            GLASS_CENTER + GLASS_RADIUS_Y
        )
        canvas.drawBitmap(tintMask, null, destination, glowPaint)
    }

    // A bulb falling off the torn wire takes no lens
    private fun getLensBulb(): Int {
        var best = -1
        for (b in 0 until GarlandSimulation.BULB_COUNT) {
            if (simulation.presence[simulation.ropeCount + b] < 1f) continue
            val lift = simulation.lift[b]
            if (lift > MIN_LIFT && (best < 0 || lift > simulation.lift[best])) best = b
        }
        return best
    }

    // The card behind the glass, refracted, inside the silhouette of the bulb
    private fun drawLens(canvas: Canvas, b: Int, lift: Float, shader: Shader) {
        setGlassCenter(b)
        val centerX = point[0]
        val centerY = point[1]
        val scale = (1 + lift * (LIFT_SCALE - 1)) * perspectiveScale(GLASS_Z, centerX, centerY) *
            BULB_SCALE
        val extent = LENS_EXTENT * scale
        val unitScale = width / GarlandSimulation.CARD_WIDTH
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && shader is RuntimeShader) {
            val socket = simulation.attach[b]
            val socketZ = (SOCKET_Z + lift * LIFT_SOCKET_Z) * PARALLAX
            val axisX = centerX - simulation.x[socket] - tiltX * socketZ
            val axisY = centerY - simulation.y[socket] - tiltY * socketZ
            val axisLength = hypot(axisX, axisY).takeIf { it > 0f } ?: 1f
            shader.setFloatUniform("center", centerX, centerY)
            shader.setFloatUniform("axis", axisX / axisLength, axisY / axisLength)
            shader.setFloatUniform("radii", GLASS_RADIUS_X * scale, GLASS_RADIUS_Y * scale)
            shader.setFloatUniform("maxShift", LENS_MAX_SHIFT * scale)
            shader.setFloatUniform("strength", lift)
            shader.setFloatUniform("magnification", LENS_MAGNIFICATION)
        } else {
            // Without runtime shaders the glass only magnifies
            val magnification = 1 + (LENS_MAGNIFICATION - 1) * lift
            lensMatrix.setScale(1 / unitScale, 1 / unitScale)
            lensMatrix.postTranslate(-centerX, -centerY)
            lensMatrix.postScale(magnification, magnification)
            lensMatrix.postTranslate(centerX, centerY)
            shader.setLocalMatrix(lensMatrix)
        }
        lensPaint.shader = shader
        lensPaint.alpha = toAlpha(lift)
        val layer = canvas.saveLayer(
            centerX - extent,
            centerY - extent,
            centerX + extent,
            centerY + extent,
            null
        )
        canvas.withSave {
            transformToBulb(this, b, PARALLAX, 0f, 0f, 1f)
            val sprite = BULB_OFF_SPRITES[0]
            destination.set(
                -BULB_ANCHOR_X,
                -BULB_ANCHOR_Y,
                sprite.unitWidth - BULB_ANCHOR_X,
                sprite.unitHeight - BULB_ANCHOR_Y
            )
            drawBitmap(atlasBitmap, sprite.source, destination, lensMaskPaint)
        }
        canvas.drawRect(
            centerX - extent,
            centerY - extent,
            centerX + extent,
            centerY + extent,
            lensPaint
        )
        canvas.restoreToCount(layer)
    }

    private fun drawBulbLayers(canvas: Canvas, b: Int, level: Float, alpha: Float) {
        drawBulbLayer(canvas, b, BULB_OFF_SPRITES, alpha)
        if (level >= MIN_INTENSITY) drawBulbLayer(canvas, b, BULB_ON_SPRITES, level * alpha)
    }

    // Each next sprite covers the sum so far in its share of it, which blends the sprites by their weights
    private fun drawBulbLayer(canvas: Canvas, b: Int, sprites: Array<Sprite>, alpha: Float) {
        var sum = 0f
        for (c in 0 until GarlandSimulation.PALETTE_SIZE) {
            val weight = simulation.colorWeights[b * GarlandSimulation.PALETTE_SIZE + c]
            if (weight < MIN_WEIGHT) continue
            sum += weight
            drawSprite(
                canvas,
                sprites[c],
                -BULB_ANCHOR_X,
                -BULB_ANCHOR_Y,
                toAlpha(alpha * weight / sum)
            )
        }
    }

    private fun drawBox(canvas: Canvas) {
        transformToBox(canvas)
        drawSprite(
            canvas,
            BOX_SPRITE,
            -BOX_SPRITE.unitWidth / 2,
            -BOX_SPRITE.unitHeight / 2,
            OPAQUE
        )
        ledPaint.color = if (simulation.isDark) {
            LED_OFF_COLOR
        } else {
            toColor(simulation.ledColor, 0.4f + simulation.ledLevel * 0.6f)
        }
        canvas.drawCircle(LED_X, LED_Y, LED_RADIUS, ledPaint)
        canvas.restore()
    }

    // On the card surface, so a pool stays under its bulb whatever the tilt
    private fun drawPools(canvas: Canvas) {
        val x = simulation.x
        val y = simulation.y
        val alpha = POOL_ALPHA * if (isOnLightCard) LIGHT_CARD_POOL else 1f
        for (b in 0 until GarlandSimulation.BULB_COUNT) {
            val level = simulation.intensity[b] * simulation.shimmer[b]
            if (level < MIN_INTENSITY) continue
            val k = simulation.ropeCount + b
            val centerX = x[k] + POOL_X
            val centerY = y[k] + POOL_Y
            destination.set(
                centerX - POOL_RADIUS_X,
                centerY - POOL_RADIUS_Y,
                centerX + POOL_RADIUS_X,
                centerY + POOL_RADIUS_Y
            )
            setBulbColor(b)
            lightPaint.color = toColor(bulbColor, level * alpha)
            canvas.drawBitmap(poolMask, null, destination, lightPaint)
        }
    }

    private fun drawHalos(canvas: Canvas) {
        val alpha = HALO_ALPHA * if (isOnLightCard) LIGHT_CARD_HALO else 1f
        for (b in 0 until GarlandSimulation.BULB_COUNT) {
            val level = simulation.intensity[b] * simulation.shimmer[b]
            if (level < MIN_INTENSITY) continue
            setGlassCenter(b)
            // Grows with the glass, as the root of the area its transform scales by
            val radius = HALO_RADIUS * BULB_SCALE *
                (1 + simulation.lift[b] * (LIFT_SCALE - 1)) *
                perspectiveScale(GLASS_Z, point[0], point[1])
            destination.set(
                point[0] - radius,
                point[1] - radius,
                point[0] + radius,
                point[1] + radius
            )
            drawWhitenedLight(
                canvas,
                b,
                haloColorMask,
                haloWhiteMask,
                level * alpha,
                getShare(b, HALO_WHITE_SHARES)
            )
        }
    }

    // The hot filament, which turns the middle of a lit bulb nearly white
    private fun drawFilaments(canvas: Canvas) {
        val hasLens = lensShader != null && canvas.isHardwareAccelerated
        for (b in 0 until GarlandSimulation.BULB_COUNT) {
            val lens = if (hasLens) simulation.lift[b] * LENS_FILAMENT_DIM else 0f
            val level = simulation.intensity[b] * simulation.shimmer[b] * (1 - lens) *
                getShare(b, FILAMENT_SHARES_BY_COLOR)
            if (level < MIN_INTENSITY) continue
            canvas.withSave {
                transformToBulb(this, b, PARALLAX, 0f, 0f, 1f)
                destination.set(
                    -FILAMENT_RADIUS,
                    FILAMENT_Y - FILAMENT_RADIUS,
                    FILAMENT_RADIUS,
                    FILAMENT_Y + FILAMENT_RADIUS
                )
                drawWhitenedLight(
                    this,
                    b,
                    filamentColorMask,
                    filamentWhiteMask,
                    level * FILAMENT_ALPHA,
                    1f
                )
            }
        }
    }

    // With less white, the white mask's share goes back to the light's own color
    private fun drawWhitenedLight(
        canvas: Canvas,
        b: Int,
        colorMask: Bitmap,
        whiteMask: Bitmap,
        alpha: Float,
        whiteShare: Float
    ) {
        setBulbColor(b)
        lightPaint.color = toColor(bulbColor, alpha)
        canvas.drawBitmap(colorMask, null, destination, lightPaint)
        if (whiteShare < 1f) {
            lightPaint.color = toColor(bulbColor, alpha * (1 - whiteShare))
            canvas.drawBitmap(whiteMask, null, destination, lightPaint)
        }
        lightPaint.color = Color.argb(toAlpha(alpha * whiteShare), OPAQUE, OPAQUE, OPAQUE)
        canvas.drawBitmap(whiteMask, null, destination, lightPaint)
    }

    // The bulb's share of a light pass, by the weights of its palette colors
    private fun getShare(b: Int, shares: FloatArray): Float {
        var share = 0f
        for (c in 0 until GarlandSimulation.PALETTE_SIZE) {
            share += simulation.colorWeights[b * GarlandSimulation.PALETTE_SIZE + c] * shares[c]
        }
        return share
    }

    private fun drawLed(canvas: Canvas) {
        transformToBox(canvas)
        lightPaint.color = toColor(simulation.ledColor, simulation.ledLevel * 0.7f)
        destination.set(
            LED_X - LED_GLOW_RADIUS,
            LED_Y - LED_GLOW_RADIUS,
            LED_X + LED_GLOW_RADIUS,
            LED_Y + LED_GLOW_RADIUS
        )
        canvas.drawBitmap(fadeMask, null, destination, lightPaint)
        canvas.restore()
    }

    // Sparks and their flashes add light at the wire's height over the card. A garland that stands still draws none,
    // since they would hang in the air.
    private fun drawSparks(canvas: Canvas) {
        if (!isMoving || (simulation.sparkCount == 0 && simulation.flashCount == 0)) return
        canvas.withSave {
            translate(tiltX * WIRE_Z * PARALLAX, tiltY * WIRE_Z * PARALLAX)
            for (i in 0 until simulation.flashCount) {
                val radius = simulation.flashRadius[i]
                val centerX = simulation.flashX[i]
                val centerY = simulation.flashY[i]
                val alpha = simulation.flashAlpha[i] *
                    (1 - simulation.flashAge[i] / simulation.flashDuration[i])
                destination.set(
                    centerX - radius,
                    centerY - radius,
                    centerX + radius,
                    centerY + radius
                )
                lightPaint.color = toColor(SPARK_HOT_COLOR, alpha)
                drawBitmap(sparkFlashHotMask, null, destination, lightPaint)
                lightPaint.color = toColor(SPARK_COOL_COLOR, alpha)
                drawBitmap(sparkFlashCoolMask, null, destination, lightPaint)
            }
            for (i in 0 until simulation.sparkCount) {
                val age = simulation.sparkAge[i] / simulation.sparkLife[i]
                for (c in 0 until 3) {
                    val hot = SPARK_HOT_COLOR[c]
                    sparkColor[c] = hot + (SPARK_COOL_COLOR[c] - hot) * age
                }
                val alpha = 1 - age
                val sparkX = simulation.sparkX[i]
                val sparkY = simulation.sparkY[i]
                sparkTailPaint.color = toColor(sparkColor, alpha * SPARK_TAIL_ALPHA)
                drawLine(
                    sparkX,
                    sparkY,
                    sparkX - simulation.sparkVelocityX[i] * SPARK_TAIL,
                    sparkY - simulation.sparkVelocityY[i] * SPARK_TAIL,
                    sparkTailPaint
                )
                lightPaint.color = toColor(sparkColor, alpha * SPARK_HALO_ALPHA)
                destination.set(
                    sparkX - SPARK_HALO_RADIUS,
                    sparkY - SPARK_HALO_RADIUS,
                    sparkX + SPARK_HALO_RADIUS,
                    sparkY + SPARK_HALO_RADIUS
                )
                drawBitmap(fadeMask, null, destination, lightPaint)
                sparkDotPaint.color = toColor(sparkColor, alpha)
                drawCircle(sparkX, sparkY, SPARK_RADIUS, sparkDotPaint)
            }
        }
    }

    private fun drawSprite(canvas: Canvas, sprite: Sprite, left: Float, top: Float, alpha: Int) {
        destination.set(left, top, left + sprite.unitWidth, top + sprite.unitHeight)
        spritePaint.alpha = alpha
        canvas.drawBitmap(atlasBitmap, sprite.source, destination, spritePaint)
    }

    // Saves the canvas, which the caller restores
    private fun transformToBox(canvas: Canvas) {
        val x = GarlandSimulation.BOX_X + tiltX * BOX_Z * PARALLAX
        val y = GarlandSimulation.BOX_Y + tiltY * BOX_Z * PARALLAX
        val scale = (1 - simulation.boxPress * BOX_PRESS_SCALE) * perspectiveScale(BOX_Z, x, y) *
            BULB_SCALE
        canvas.save()
        canvas.translate(x, y)
        canvas.rotate(GarlandSimulation.BOX_ANGLE_DEGREES)
        canvas.scale(scale, scale)
    }

    /**
     * Moves the origin to the top of the bulb's socket and turns the bulb's axis down. The socket and the glass shift
     * by their heights over the card times `depth`, so a bulb leans towards the side of the card that moves away. A
     * lifted bulb rises, grows around the middle of its glass and stretches with its motion.
     */
    private fun transformToBulb(
        canvas: Canvas,
        b: Int,
        depth: Float,
        shiftX: Float,
        shiftY: Float,
        extraScale: Float
    ) {
        val socket = simulation.attach[b]
        val k = simulation.ropeCount + b
        val lift = simulation.lift[b]
        val socketZ = (SOCKET_Z + lift * LIFT_SOCKET_Z) * depth
        val glassZ = (GLASS_Z + lift * LIFT_GLASS_Z) * depth
        val socketX = simulation.x[socket] + shiftX + tiltX * socketZ
        val socketY = simulation.y[socket] + shiftY + tiltY * socketZ
        val glassX = simulation.x[k] + shiftX + tiltX * glassZ
        val glassY = simulation.y[k] + shiftY + tiltY * glassZ
        val angle = atan2(socketX - glassX, glassY - socketY)
        val perspective = if (depth == PARALLAX) perspectiveScale(GLASS_Z, glassX, glassY) else 1f
        val scale = perspective * extraScale * BULB_SCALE
        canvas.translate(socketX, socketY)
        canvas.rotate(angle * DEGREES_PER_RADIAN)
        canvas.scale(scale, scale)

        // Around the middle of the glass: the stretch along θ in the bulb's own axes, then the growth
        val grow = 1 + lift * (LIFT_SCALE - 1)
        val flexX = simulation.flexX[b]
        val flexY = simulation.flexY[b]
        val along = 1 + hypot(flexX, flexY)
        if (grow == 1f && along == 1f) return
        val theta = (atan2(flexY, flexX) / 2 - angle) * DEGREES_PER_RADIAN
        canvas.translate(0f, GLASS_CENTER)
        canvas.rotate(theta)
        canvas.scale(along * grow, grow / along)
        canvas.rotate(-theta)
        canvas.translate(0f, -GLASS_CENTER)
    }

    // The middle of the glass after the tilt's shift and scale, into `point`
    private fun setGlassCenter(b: Int) {
        val socket = simulation.attach[b]
        val k = simulation.ropeCount + b
        val lift = simulation.lift[b]
        val socketZ = (SOCKET_Z + lift * LIFT_SOCKET_Z) * PARALLAX
        val glassZ = (GLASS_Z + lift * LIFT_GLASS_Z) * PARALLAX
        val socketX = simulation.x[socket] + tiltX * socketZ
        val socketY = simulation.y[socket] + tiltY * socketZ
        val glassX = simulation.x[k] + tiltX * glassZ
        val glassY = simulation.y[k] + tiltY * glassZ
        val length = hypot(glassX - socketX, glassY - socketY).takeIf { it > 0f } ?: 1f
        val scale = perspectiveScale(GLASS_Z, glassX, glassY) * GLASS_CENTER * BULB_SCALE / length
        point[0] = socketX + (glassX - socketX) * scale
        point[1] = socketY + (glassY - socketY) * scale
    }

    // A part over the side of the card that moves away looks a little smaller, and over the side that comes closer
    // larger
    private fun perspectiveScale(z: Float, x: Float, y: Float): Float {
        val nx = 2 * x / GarlandSimulation.CARD_WIDTH - 1
        val ny = 2 * y / CARD_HEIGHT - 1
        return 1 - z * PERSPECTIVE_SCALE * (tiltX * nx + tiltY * ny)
    }

    private fun setBulbColor(b: Int) {
        bulbColor.fill(0f)
        for (c in 0 until GarlandSimulation.PALETTE_SIZE) {
            val weight = simulation.colorWeights[b * GarlandSimulation.PALETTE_SIZE + c]
            for (channel in 0 until 3) {
                bulbColor[channel] += GarlandSimulation.LIGHT_COLORS[c][channel] * weight
            }
        }
    }

    private fun toAlpha(value: Float) = (value.coerceIn(0f, 1f) * OPAQUE).toInt()

    private fun Paint.addingLight() = apply {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            blendMode = BlendMode.PLUS
        } else {
            xfermode = PorterDuffXfermode(PorterDuff.Mode.ADD)
        }
    }

    private fun toColor(rgb: FloatArray, alpha: Float) =
        Color.argb(toAlpha(alpha), toAlpha(rgb[0]), toAlpha(rgb[1]), toAlpha(rgb[2]))
}
