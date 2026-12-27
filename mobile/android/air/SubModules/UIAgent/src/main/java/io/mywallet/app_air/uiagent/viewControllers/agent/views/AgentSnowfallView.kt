package io.mywallet.app_air.uiagent.viewControllers.agent.views

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.TimeInterpolator
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.hardware.display.DisplayManager
import android.os.Build
import android.view.Choreographer
import android.view.Display
import android.view.Surface
import android.view.View
import android.view.ViewGroup
import android.view.animation.AccelerateDecelerateInterpolator
import android.view.animation.DecelerateInterpolator
import androidx.core.graphics.createBitmap
import androidx.core.graphics.withClip
import io.mywallet.app_air.uiagent.viewControllers.agent.canAgentSnowFall
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.walletbasecontext.theme.ThemeManager
import io.mywallet.app_air.walletcontext.utils.solidColorWithAlpha
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.random.Random

/**
 * Snow falling behind the messages of a chat the user asked to "let it snow".
 *
 * The snow the user's phrase brings begins at the top: a few flakes come in first, more follow, and once the slowest
 * has fallen across the screen the snow falls as it does from then on. The snow of a chat that opens is already
 * falling. When the snow stops, no more flakes come in, those in sight fall out at the bottom, and the slow few still
 * on the screen after [FALL_OUT_S] fade away over [LAST_FLAKES_FADE_S]. The flakes also show over the backdrops of
 * the chat's header and composer, through [headerView] and [footerView], so they come in at the very top of the
 * screen and fall out at its very bottom.
 *
 * Each flake's place is a function of the snow's time, worked out 30 times a second at most and only while the snow is
 * on screen. Tilting the phone makes the snow drift toward its lower side.
 */
@SuppressLint("ViewConstructor")
internal class AgentSnowfallView(context: Context) :
    View(context),
    WThemedView,
    Choreographer.FrameCallback,
    SensorEventListener {

    private enum class FlakeStyle {
        /** A soft dot swaying from side to side */
        SWAYING,

        /** A soft dot circling as it falls, as if caught in an eddy */
        SPIRALING,

        /** A crystal turning flat to the screen */
        SPINNING,

        /** A crystal turning over in the air, so it narrows and widens again */
        TUMBLING;

        val isCrystal: Boolean
            get() = this == SPINNING || this == TUMBLING
    }

    private enum class CrystalShape {
        /** Six arms, each with two pairs of twigs */
        DENDRITE,

        /** A hexagon in the middle with six short spokes */
        PLATE,

        /** Six arms feathered with three pairs of short twigs */
        FERN,

        /** Six forked arms with six short ones between them */
        STAR
    }

    /** Periods and phases are in seconds and in parts of a period */
    private class Flake(
        /** 0 is the farthest flake, the smallest, faintest and slowest; 1 the nearest */
        val depth: Float,
        val style: FlakeStyle,
        val shape: CrystalShape,
        val x: Float,
        val fallPhase: Float,
        val swayPhase: Float,
        val swayHalfPeriod: Float,
        val driftPhase: Float,
        val driftHalfPeriod: Float,
        /** Negative for a flake that turns counterclockwise */
        val spinDuration: Float,
        val tumbleDuration: Float,
        /**
         * The points of the flake's own loop of wandering, each an across and an along from -1 to 1, so that it
         * hurries, lingers and veers on its way down as if in eddies of air, unlike the flakes around it
         */
        val wanderPoints: FloatArray,
        val wanderDuration: Float,
        val wanderPhase: Float,
        /**
         * A random value from 0 to 1. A flake that would first come in within [THICKENING_S] waits one more fall when
         * this value is at least its share of that time.
         */
        val entryChance: Float
    ) {
        val opacity: Float
            get() = 0.55f + 0.4f * depth
    }

    /** A flake's way down the snow as laid out, and its line across, which the tilt of the phone speeds up or turns */
    private class Track(val flake: Flake, density: Float, width: Int, height: Int) {
        val size =
            density * if (flake.style.isCrystal) 10 + 8 * flake.depth else 3 + 6 * flake.depth
        val fallSpeed = density * (24 + 46 * flake.depth)
        val swayAmplitude = density * (4 + 12 * flake.depth)
        val spiralRadius = density * (8 + 10 * flake.depth)
        val driftAmplitude = density * (10 + 26 * flake.depth)
        val wanderAcross = density * (5 + 9 * flake.depth)
        val wanderAlong = density * (2 + 7 * flake.depth)

        // Past the top and bottom by as far as the flake circles and wanders along its fall, so it comes in and goes
        // out of sight
        val isSpiraling = flake.style == FlakeStyle.SPIRALING
        val spiralMargin = if (isSpiraling) spiralRadius * SPIRAL_ALONG_SHARE else 0f
        val fallMargin = size + spiralMargin + wanderAlong * WANDER_REACH
        var fallDuration = findFallDuration(height)
            private set

        /** When the flake's first fall from above the top begins; before the snow began for snow already falling */
        var fallStart = 0.0

        /** When the flake's last fall ends, once the snow has stopped */
        var fallEnd = Double.POSITIVE_INFINITY

        // Past either edge by as far as the flake swings, so it wraps around out of sight
        val reach = driftAmplitude + max(swayAmplitude, spiralRadius) + wanderAcross * WANDER_REACH
        val minX = -(reach + size)
        private var span = width - 2 * minX
        private var lineX = minX + flake.x * span
        private var lineTime = 0.0
        private var velocity = 0f

        // The place the frame shows the flake in, and how it turns and fades there
        var isShown = false
        var x = 0f
        var y = 0f
        var angle = 0f
        var scaleX = 1f
        var fade = 1f

        /** When the snow dropped the flake, as the screen narrowed, so it fades away */
        var dropTime: Double? = null

        fun findLineX(time: Double): Float {
            val travelled = lineX - minX + velocity * (time - lineTime).toFloat()
            return minX + travelled - span * floor(travelled / span)
        }

        /**
         * Keeps the flake at the same share of its way across the new [width], and where it is in its fall and at its
         * speed, so that it falls on to the bottom of the new [height]. A flake already below a lower bottom comes in at
         * the top when its fall would have ended, or, once the snow has stopped, is gone. One waiting above the top
         * comes in as it would have.
         */
        fun resize(width: Int, height: Int, time: Double) {
            val share = (findLineX(time) - minX) / span
            span = width - 2 * minX
            lineX = minX + share * span
            lineTime = time
            val newFallDuration = findFallDuration(height)
            if (time >= fallStart && time < fallEnd) {
                val fallen = (time - fallStart) % fallDuration
                val currentFallStart = time - fallen
                val isLastFall = fallEnd.isFinite()
                if (fallen < newFallDuration) {
                    fallStart = currentFallStart
                    if (isLastFall) fallEnd = currentFallStart + newFallDuration
                } else if (isLastFall) {
                    fallEnd = time
                } else {
                    fallStart = currentFallStart + fallDuration
                }
            }
            fallDuration = newFallDuration
        }

        private fun findFallDuration(height: Int) = (height + 2 * fallMargin) / fallSpeed.toDouble()

        /** Carries the flake on from where it is at [time] at [velocity] pixels a second, rightward when positive */
        fun setVelocity(velocity: Float, time: Double) {
            lineX = findLineX(time)
            lineTime = time
            this.velocity = velocity
        }

        /** Whether the flake has come in and is in sight, as of the last [place] */
        fun isInSight(height: Int) = isShown && y + size / 2 > 0 && y - size / 2 < height

        /** When the fall in progress at [time] ends */
        fun findFallEnd(time: Double): Double =
            fallStart + (floor((time - fallStart) / fallDuration) + 1) * fallDuration
    }

    /** How much of each flake shows at a height of a canvas of the given height */
    private fun interface FlakeOpacity {
        fun at(y: Float, height: Int): Float
    }

    /**
     * The flakes again over a backdrop at the screen's top or bottom, which would veil them: in full where the
     * backdrop is, and fading out with it, into the flakes beneath it. [opacity] tells how much the backdrop covers.
     */
    private inner class Overlay(private val opacity: FlakeOpacity) : View(context) {
        init {
            id = generateViewId()
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            requestSnowFrameRate()
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            if ((tracks.isEmpty() && droppedTracks.isEmpty()) || height == 0) return
            // The snow's place in the overlay, from both views' places in the overlay's parent, which holds the snow
            // too: a scale of the whole screen, as a screen over it comes or goes, leaves those places as they are
            val ancestor = parent as? View ?: return
            var offsetX = -x
            var offsetY = -y
            var view: View = this@AgentSnowfallView
            while (true) {
                offsetX += view.x
                offsetY += view.y
                val viewParent = view.parent as? View ?: return
                if (viewParent === ancestor) break
                offsetX -= viewParent.scrollX
                offsetY -= viewParent.scrollY
                view = viewParent
            }
            val clipLeft = max(0f, offsetX)
            val clipRight = min(width.toFloat(), offsetX + this@AgentSnowfallView.width)
            canvas.withClip(clipLeft, 0f, clipRight, height.toFloat()) {
                drawFlakes(this, offsetX, offsetY, height, opacity)
            }
        }
    }

    private val density = resources.displayMetrics.density
    private val header = Overlay { y, height ->
        ((height - y) / (HEADER_FADE_DP * density)).coerceIn(0f, 1f)
    }
    private val footer = Overlay { y, height ->
        (y / height).coerceIn(0f, 1f) * FOOTER_OPACITY
    }

    /** The flakes over the header's backdrop, laid out from the top of the screen to the backdrop's bottom */
    val headerView: View
        get() = header

    /** The flakes over the composer's backdrop, laid out over it */
    val footerView: View
        get() = footer

    private val overlays = listOf(header, footer)
    private val flakes = mutableListOf<Flake>()
    private val tracks = mutableListOf<Track>()
    private val droppedTracks = mutableListOf<Track>()
    private val flakeRect = RectF()
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private var isDarkRendered: Boolean? = null
    private var dotImage: Bitmap? = null
    private var crystalImages = emptyMap<CrystalShape, Bitmap>()
    private var colorAlpha = 1f

    // When the snow began, in seconds of `System.nanoTime`. Flakes laid out again count from it, so they keep their
    // places.
    private var startTime: Double? = null

    /** Whether the snow has stopped, so that no flakes are laid out again while those in sight fall out */
    private var isStopped = false
    private var stopTime = 0.0
    private var isFadingAway = false

    /** Whether the app's animations, the system's or Battery Saver keep the snow from falling */
    private var isHidden = !canAgentSnowFall
    private var isFrameScheduled = false
    private var lastDrawnFrameNanos = 0L
    private var vsyncNanos = FRAME_INTERVAL_NANOS / 2
    private var fadeAnimator: ValueAnimator? = null

    private val sensorManager = context.getSystemService(SensorManager::class.java)

    // Phones without a gravity sensor read the same force from the accelerometer, with the hand's motion in it, which
    // the tilt's smoothing evens out
    private val tiltSensor = sensorManager?.run {
        getDefaultSensor(Sensor.TYPE_GRAVITY) ?: getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
    }

    // The window fixes its configuration as it attaches, so its display keeps telling the rotation of that moment. The
    // display manager's display tells the current one.
    private val displayManager = context.applicationContext.getSystemService(
        DisplayManager::class.java
    )
    private var displayRotation = Surface.ROTATION_0
    private val displayListener = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) = Unit

        override fun onDisplayRemoved(displayId: Int) = Unit

        override fun onDisplayChanged(displayId: Int) {
            if (displayId == Display.DEFAULT_DISPLAY) updateDisplayRotation()
        }
    }
    private var areSensorsOn = false
    private var lastTiltNanos = 0L

    /** The phone's lean within the screen's plane, smoothed: negative when it leans to the left */
    private var tilt = 0f

    /** The sideways speed of the snow, in parts of each flake's fall speed */
    private var wind = 0f
    private var lastWindUpdateTime = 0.0

    private val fadeLastFlakesAway = Runnable { fadeLastFlakesAway() }
    private val removeFromScreen = Runnable { removeFromScreen() }
    private val onScreen = AgentOnScreenTracker(this) { wake() }

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        requestSnowFrameRate()
    }

    /** Whether the snow begins at the top. It begins the first time the chat is shown, so the user sees it begin. */
    var shouldFallIn = false

    /** Whether the chat is on screen. The snow follows the phone's tilt only while it is. */
    var isChatShown = false
        set(value) {
            if (field == value) return
            field = value
            if (value && shouldFallIn && startTime == null) {
                startTime = readClock()
                rebuildTracks()
            }
            if (value) wake() else setSensorsOn(false)
        }

    /** Stops the snow, and takes it off the screen once its last flakes are gone */
    fun stopAndRemove() {
        isStopped = true
        isChatShown = false
        val now = readClock()
        stopTime = now
        droppedTracks.clear()
        tracks.retainAll { track ->
            place(track, now)
            if (!track.isInSight(height)) return@retainAll false
            track.fallEnd = track.findFallEnd(now)
            true
        }
        invalidateSnow()
        scheduleRemoval(now)
    }

    /**
     * Fades away the flakes of the stopped snow still on the screen [FALL_OUT_S] after it stopped, or takes the snow
     * off the screen once the last of them falls out before that
     */
    private fun scheduleRemoval(now: Double) {
        if (isFadingAway) return
        removeCallbacks(fadeLastFlakesAway)
        removeCallbacks(removeFromScreen)
        val end = max(now, tracks.maxOfOrNull { it.fallEnd } ?: now)
        val fadeTime = stopTime + FALL_OUT_S
        if (end > fadeTime) {
            postDelayed(fadeLastFlakesAway, ((fadeTime - now) * MILLIS_PER_SECOND).toLong())
        } else {
            postDelayed(removeFromScreen, ((end - now) * MILLIS_PER_SECOND).toLong())
        }
    }

    /** Fades the snow in, for snow that shows on a chat already on screen without falling in from the top */
    fun fadeIn() {
        animateAlpha(0f, 1f, FADE_IN_S, DecelerateInterpolator())
    }

    /** Shows the snow, or hides it while the app's animations, the system's or Battery Saver keep it from falling */
    fun updateVisibility() {
        val isHidden = !canAgentSnowFall
        if (isHidden == this.isHidden) return
        this.isHidden = isHidden
        if (isHidden) {
            tracks.clear()
            droppedTracks.clear()
            setSensorsOn(false)
            invalidateSnow()
            if (isStopped) removeFromScreen()
        } else {
            rebuildTracks()
            if (isAttachedToWindow) fadeIn()
        }
    }

    override fun updateTheme() {
        renderImages()
        invalidateSnow()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        vsyncNanos = (NANOS_PER_SECOND / (display?.refreshRate ?: DEFAULT_REFRESH_RATE)).toLong()
        onScreen.attach()
        wake()
    }

    override fun onDetachedFromWindow() {
        onScreen.detach()
        super.onDetachedFromWindow()
        Choreographer.getInstance().removeFrameCallback(this)
        isFrameScheduled = false
        setSensorsOn(false)
        // Stopped snow leaves with its chat rather than keep it until the last flakes are gone
        if (isStopped) {
            removeCallbacks(fadeLastFlakesAway)
            removeCallbacks(removeFromScreen)
            fadeAnimator?.run {
                removeAllListeners()
                cancel()
            }
            post(removeFromScreen)
        }
    }

    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        onScreen.setVisibilityAggregated(isVisible)
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        if (w == 0 || h == 0) return
        if (tracks.isNotEmpty()) resizeTracks() else rebuildTracks()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        drawFlakes(canvas, 0f, 0f, height, null)
    }

    // Frames

    private fun readClock() = System.nanoTime() / NANOS_PER_SECOND

    // The flakes move a few pixels between frames, so the display may draw the snow at a lower rate
    private fun View.requestSnowFrameRate() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            requestedFrameRate = FRAME_RATE
        }
    }

    // Draws the next frame at once
    private fun wake() {
        if (!isAttachedToWindow) return
        Choreographer.getInstance().removeFrameCallback(this)
        isFrameScheduled = false
        scheduleFrame(0L)
    }

    private fun scheduleFrame(delayMs: Long) {
        if (isFrameScheduled) return
        isFrameScheduled = true
        Choreographer.getInstance().postFrameCallbackDelayed(this, delayMs)
    }

    override fun doFrame(frameTimeNanos: Long) {
        isFrameScheduled = false
        if (!isAttachedToWindow || (tracks.isEmpty() && droppedTracks.isEmpty())) {
            setSensorsOn(false)
            return
        }
        // The snow starts again as it comes on screen
        if (!onScreen.isOnScreen) {
            setSensorsOn(false)
            return
        }
        setSensorsOn(isChatShown)
        // At most 30 frames a second: the flakes move a few pixels between them, so the screen, and the blurred
        // backdrops over the snow, don't redraw at the display's full rate while the chat is still
        if (frameTimeNanos - lastDrawnFrameNanos >= FRAME_INTERVAL_NANOS - vsyncNanos / 2) {
            lastDrawnFrameNanos = frameTimeNanos
            val now = frameTimeNanos / NANOS_PER_SECOND
            tracks.forEach { place(it, now) }
            droppedTracks.forEach { place(it, now) }
            droppedTracks.removeAll { it.fade <= 0f }
            invalidateSnow()
        }
        scheduleFrame(0L)
    }

    private fun invalidateSnow() {
        invalidate()
        overlays.forEach(View::invalidate)
    }

    private fun animateAlpha(
        from: Float,
        to: Float,
        durationS: Double,
        interpolator: TimeInterpolator,
        onEnd: (() -> Unit)? = null
    ) {
        fadeAnimator?.cancel()
        val views = listOf(this) + overlays
        views.forEach { it.alpha = from }
        fadeAnimator = ValueAnimator.ofFloat(from, to).apply {
            duration = (durationS * MILLIS_PER_SECOND).toLong()
            this.interpolator = interpolator
            addUpdateListener { animator ->
                val alpha = animator.animatedValue as Float
                views.forEach { it.alpha = alpha }
            }
            if (onEnd != null) {
                addListener(object : AnimatorListenerAdapter() {
                    override fun onAnimationEnd(animation: Animator) = onEnd()
                })
            }
            start()
        }
    }

    private fun fadeLastFlakesAway() {
        isFadingAway = true
        animateAlpha(alpha, 0f, LAST_FLAKES_FADE_S, AccelerateDecelerateInterpolator()) {
            removeFromScreen()
        }
    }

    private fun removeFromScreen() {
        removeCallbacks(fadeLastFlakesAway)
        removeCallbacks(removeFromScreen)
        tracks.clear()
        droppedTracks.clear()
        setSensorsOn(false)
        (parent as? ViewGroup)?.removeView(this)
        overlays.forEach { (it.parent as? ViewGroup)?.removeView(it) }
    }

    // Tilt

    private fun setSensorsOn(isOn: Boolean) {
        if (areSensorsOn == isOn) return
        val manager = sensorManager ?: return
        val sensor = tiltSensor ?: return
        areSensorsOn = isOn
        if (isOn) {
            lastTiltNanos = 0L
            updateDisplayRotation()
            displayManager?.registerDisplayListener(displayListener, null)
            manager.registerListener(this, sensor, TILT_SAMPLING_US)
        } else {
            manager.unregisterListener(this)
            displayManager?.unregisterDisplayListener(displayListener)
        }
    }

    private fun updateDisplayRotation() {
        displayRotation =
            displayManager?.getDisplay(Display.DEFAULT_DISPLAY)?.rotation ?: Surface.ROTATION_0
    }

    /**
     * Turns the snow toward the side of the screen gravity pulls to. The sensor reads the force that holds the phone,
     * opposite to the pull, along the phone's own axes, which turn with the screen in landscape.
     */
    override fun onSensorChanged(event: SensorEvent) {
        val values = event.values
        val holdAcross: Float
        val holdUp: Float
        when (displayRotation) {
            Surface.ROTATION_90 -> {
                holdAcross = -values[1]
                holdUp = values[0]
            }

            Surface.ROTATION_180 -> {
                holdAcross = -values[0]
                holdUp = -values[1]
            }

            Surface.ROTATION_270 -> {
                holdAcross = values[1]
                holdUp = -values[0]
            }

            else -> {
                holdAcross = values[0]
                holdUp = values[1]
            }
        }
        val elapsed = if (lastTiltNanos == 0L) {
            1.0 / TILT_SAMPLES_PER_S
        } else {
            (event.timestamp - lastTiltNanos) / NANOS_PER_SECOND
        }
        lastTiltNanos = event.timestamp
        val lean = computeScreenTilt(
            -holdAcross / SensorManager.GRAVITY_EARTH,
            -holdUp / SensorManager.GRAVITY_EARTH
        )
        // The share of the change taken at each of 30 samples a second, whatever the sensor's rate
        val samples = (elapsed.coerceIn(0.0, MAX_TILT_GAP_S) * TILT_SAMPLES_PER_S).toFloat()
        val smoothing = 1 - (1 - TILT_SMOOTHING).pow(samples)
        tilt += (lean - tilt) * smoothing
        val strength = min(max(0f, abs(tilt) - LEVEL_TILT) * WIND_PER_TILT, MAX_WIND)
        val wind = if (tilt < 0) -strength else strength
        val now = readClock()
        if (abs(wind - this.wind) <= MIN_WIND_CHANGE && (wind == 0f) == (this.wind == 0f)) return
        if (now - lastWindUpdateTime < WIND_UPDATE_INTERVAL_S) return
        this.wind = wind
        lastWindUpdateTime = now
        tracks.forEach { it.setVelocity(wind * it.fallSpeed, now) }
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit

    // Flakes

    private val flakeCount: Int
        get() {
            val areaCount = (width / density * (height / density) / AREA_PER_FLAKE_DP).toInt()
            return areaCount.coerceIn(MIN_FLAKES, MAX_FLAKES)
        }

    private fun rebuildTracks() {
        tracks.clear()
        droppedTracks.clear()
        invalidateSnow()
        val isWaitingToFallIn = shouldFallIn && startTime == null
        if (isStopped || isHidden || width == 0 || height == 0 || isWaitingToFallIn) return
        val count = flakeCount
        // The flakes stay the same ones, so the snow keeps its look as the screen resizes
        while (flakes.size > count) flakes.removeAt(flakes.lastIndex)
        while (flakes.size < count) flakes.add(makeFlake())
        if (dotImage == null) renderImages()
        val now = readClock()
        val startTime = startTime ?: now.also { startTime = it }
        val entryStart = startTime.takeIf { shouldFallIn }
        for (flake in flakes) addTrack(flake, startTime, entryStart, now)
        wake()
    }

    /**
     * Keeps every flake falling where it is as the screen resizes, and adds or drops only the flakes the new size needs.
     * A dropped flake fades away quickly, and a new one waits above the top until it comes in.
     */
    private fun resizeTracks() {
        val now = readClock()
        val count = if (isStopped) tracks.size else flakeCount
        tracks.forEach { it.resize(width, height, now) }
        droppedTracks.forEach { it.resize(width, height, now) }
        if (isStopped && isAttachedToWindow) scheduleRemoval(now)
        while (tracks.size > count) {
            val track = tracks.removeAt(tracks.lastIndex)
            flakes.remove(track.flake)
            track.dropTime = now
            droppedTracks.add(track)
        }
        while (tracks.size < count) {
            val flake = makeFlake()
            flakes.add(flake)
            addTrack(flake, startTime ?: now, entryStart = now, now)
        }
    }

    /**
     * [entryStart] is when the flake begins its wait above the top, as the snow begins, or null for snow that falls as
     * if it had fallen since long before [startTime]
     */
    private fun addTrack(flake: Flake, startTime: Double, entryStart: Double?, now: Double) {
        val track = Track(flake, density, width, height)
        track.fallStart = if (entryStart == null) {
            startTime - flake.fallPhase * track.fallDuration
        } else {
            entryStart + computeEntryDelay(flake, track.fallDuration)
        }
        track.setVelocity(wind * track.fallSpeed, now)
        tracks.add(track)
    }

    /**
     * How long after the snow begins [flake] first comes in at the top: when it would come in again had the snow been
     * falling all along, so that the snow falls as always once the flake's first fall is over. Of the flakes that would
     * come in while the snow thickens, fewer come in the earlier they would, and the rest wait one fall more.
     */
    private fun computeEntryDelay(flake: Flake, fallDuration: Double): Double {
        val delay = (1 - flake.fallPhase) * fallDuration
        if (delay >= THICKENING_S || flake.entryChance < delay / THICKENING_S) return delay
        return delay + fallDuration
    }

    // Works out where the frame at `time` shows the flake
    private fun place(track: Track, time: Double) {
        val flake = track.flake
        val fallen = time - track.fallStart
        track.fade =
            track.dropTime?.let { 1 - ((time - it) / DROPPED_FLAKE_FADE_S).toFloat() } ?: 1f
        if (fallen < 0 || time >= track.fallEnd || track.fade <= 0f) {
            track.isShown = false
            return
        }
        // The sway, drift, wandering and turns count from when the snow began, so a flake laid out again goes on as it
        // was
        val snowTime = time - (startTime ?: time)
        var x = track.findLineX(time)
        var y = -track.fallMargin + (fallen % track.fallDuration).toFloat() * track.fallSpeed
        // A quick sway on a slow drift, with periods unlike the fall's, so a flake takes a new line every time it falls
        // again
        if (flake.style == FlakeStyle.SPIRALING) {
            // A swing across and one along the fall a quarter turn later make a loop
            val halfPeriod = flake.swayHalfPeriod * SPIRAL_PERIOD_SHARE
            val alongRadius = track.spiralRadius * SPIRAL_ALONG_SHARE
            x += computeSwing(snowTime, track.spiralRadius, halfPeriod, flake.swayPhase)
            y += computeSwing(snowTime, alongRadius, halfPeriod, flake.swayPhase + QUARTER_TURN)
        } else {
            x += computeSwing(snowTime, track.swayAmplitude, flake.swayHalfPeriod, flake.swayPhase)
        }
        x += computeSwing(snowTime, track.driftAmplitude, flake.driftHalfPeriod, flake.driftPhase)
        val wanderShare = ((snowTime / flake.wanderDuration + flake.wanderPhase) % 1.0).toFloat()
        x += computeWander(flake.wanderPoints, wanderShare, 0) * track.wanderAcross
        y += computeWander(flake.wanderPoints, wanderShare, 1) * track.wanderAlong
        track.x = x
        track.y = y
        track.angle = if (flake.style.isCrystal) {
            val turns = (snowTime / abs(flake.spinDuration) + flake.fallPhase) % 1.0
            (if (flake.spinDuration > 0) 360 else -360) * turns.toFloat()
        } else {
            0f
        }
        track.scaleX = if (flake.style == FlakeStyle.TUMBLING) {
            cos(2 * PI * (snowTime / flake.tumbleDuration + flake.swayPhase)).toFloat()
        } else {
            1f
        }
        track.isShown = true
    }

    /**
     * Draws the flakes shown, moved by [offsetX] and [offsetY], those within [height] of the canvas. [cover] tells how
     * much of each flake shows, all of it without one.
     */
    private fun drawFlakes(
        canvas: Canvas,
        offsetX: Float,
        offsetY: Float,
        height: Int,
        cover: FlakeOpacity?
    ) {
        val dot = dotImage ?: return
        // The index loop allocates no iterator, and the snow draws up to three times a frame
        for (index in 0 until tracks.size + droppedTracks.size) {
            val track = tracks.getOrNull(index) ?: droppedTracks[index - tracks.size]
            if (!track.isShown) continue
            val x = track.x + offsetX
            val y = track.y + offsetY
            val half = track.size / 2
            if (y + half < 0 || y - half > height) continue
            val shown = if (cover == null) 1f else cover.at(y, height)
            val opacity = colorAlpha * track.flake.opacity * track.fade * shown
            if (opacity <= 0f) continue
            paint.alpha = (opacity * 255).toInt().coerceIn(0, 255)
            val isCrystal = track.flake.style.isCrystal
            val image = (if (isCrystal) crystalImages[track.flake.shape] else null) ?: dot
            val saveCount = canvas.save()
            canvas.translate(x, y)
            if (track.angle != 0f) canvas.rotate(track.angle)
            if (track.scaleX != 1f) canvas.scale(track.scaleX, 1f)
            flakeRect.set(-half, -half, half, half)
            canvas.drawBitmap(image, null, flakeRect, paint)
            canvas.restoreToCount(saveCount)
        }
    }

    // Images

    /** The flakes' images, in the color of the theme drawn opaque, so that crossing strokes don't add up their alpha */
    private fun renderImages() {
        val isDark = ThemeManager.isDark
        if (isDark == isDarkRendered && dotImage != null) return
        isDarkRendered = isDark
        // Dimmed on the dark background, where white flakes would be as bright as the messages' text
        val color = if (isDark) DARK_COLOR else LIGHT_COLOR
        colorAlpha = Color.alpha(color) / 255f
        val opaque = color.solidColorWithAlpha(255)
        dotImage = renderDot(opaque)
        crystalImages = CrystalShape.entries.associateWith { renderCrystal(it, opaque) }
    }

    /** A soft round flake, dense in the middle and fading out to its edge */
    private fun renderDot(color: Int): Bitmap {
        val side = DOT_SIDE_DP * density
        val bitmap = createBitmap(side.toInt(), side.toInt())
        val center = side / 2
        val gradientPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = RadialGradient(
                center,
                center,
                center,
                intArrayOf(
                    color,
                    color.solidColorWithAlpha(DOT_MIDDLE_ALPHA),
                    color.solidColorWithAlpha(0)
                ),
                floatArrayOf(0f, DOT_MIDDLE_STOP, 1f),
                Shader.TileMode.CLAMP
            )
        }
        Canvas(bitmap).drawCircle(center, center, center, gradientPaint)
        return bitmap
    }

    private fun renderCrystal(shape: CrystalShape, color: Int): Bitmap {
        val side = CRYSTAL_SIDE_DP * density
        val bitmap = createBitmap(side.toInt(), side.toInt())
        val canvas = Canvas(bitmap)
        canvas.translate(side / 2, side / 2)
        val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            this.color = color
            style = Paint.Style.STROKE
            strokeWidth = CRYSTAL_LINE_DP * density
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        val radius = side / 2 - CRYSTAL_INSET_DP * density
        when (shape) {
            CrystalShape.DENDRITE ->
                drawArms(
                    canvas,
                    strokePaint,
                    0f,
                    radius,
                    floatArrayOf(0.45f, 0.3f, 0.7f, 0.22f),
                    PI / 3
                )

            CrystalShape.PLATE -> {
                val plateRadius = radius * 0.4f
                val plate = Path()
                for (corner in 0 until 6) {
                    val angle = corner * PI / 3 - PI / 2
                    val x = (plateRadius * cos(angle)).toFloat()
                    val y = (plateRadius * sin(angle)).toFloat()
                    if (corner == 0) plate.moveTo(x, y) else plate.lineTo(x, y)
                }
                plate.close()
                canvas.drawPath(plate, strokePaint)
                drawArms(
                    canvas,
                    strokePaint,
                    plateRadius,
                    radius,
                    floatArrayOf(0.78f, 0.18f),
                    PI / 4
                )
            }

            CrystalShape.FERN -> {
                val twigs = floatArrayOf(0.32f, 0.2f, 0.52f, 0.24f, 0.72f, 0.18f)
                drawArms(canvas, strokePaint, 0f, radius, twigs, PI / 4)
                strokePaint.style = Paint.Style.FILL
                canvas.drawCircle(0f, 0f, FERN_CENTER_DP / 2 * density, strokePaint)
            }

            CrystalShape.STAR -> {
                drawArms(canvas, strokePaint, 0f, radius * 0.82f, floatArrayOf(1f, 0.22f), PI / 5)
                canvas.rotate(30f)
                drawArms(canvas, strokePaint, 0f, radius * 0.42f, floatArrayOf(), 0.0)
            }
        }
        return bitmap
    }

    /**
     * Six arms from [start] out to [length], each with pairs of twigs: [twigs] holds, for each pair, how far along the
     * arm it grows and how long it is, in parts of the arm's length, and the twigs point outward at [twigAngle] from it
     */
    private fun drawArms(
        canvas: Canvas,
        paint: Paint,
        start: Float,
        length: Float,
        twigs: FloatArray,
        twigAngle: Double
    ) {
        val path = Path()
        path.moveTo(0f, -start)
        path.lineTo(0f, -length)
        for (index in twigs.indices step 2) {
            val baseY = -length * twigs[index]
            val twigLength = length * twigs[index + 1]
            for (direction in intArrayOf(-1, 1)) {
                path.moveTo(0f, baseY)
                path.lineTo(
                    direction * twigLength * sin(twigAngle).toFloat(),
                    baseY - twigLength * cos(twigAngle).toFloat()
                )
            }
        }
        for (arm in 0 until 6) {
            val saveCount = canvas.save()
            canvas.rotate(arm * 60f)
            canvas.drawPath(path, paint)
            canvas.restoreToCount(saveCount)
        }
    }

    companion object {
        private const val AREA_PER_FLAKE_DP = 5000f
        private const val MIN_FLAKES = 24
        private const val MAX_FLAKES = 120

        // The share of the tilt change the snow takes at each of 30 motion samples a second, so it reaches a new tilt
        // in about 0.5 s
        private const val TILT_SMOOTHING = 0.2f
        private const val TILT_SAMPLES_PER_S = 30
        private const val TILT_SAMPLING_US = 1_000_000 / TILT_SAMPLES_PER_S

        // The tilt that leaves the snow falling straight, about 3°, as no hand holds a phone quite level
        private const val LEVEL_TILT = 0.05f

        // How fast the snow drifts sideways for the tilt, in parts of each flake's fall speed: it slants more than the
        // phone leans, 46° for 30°, so that the drift shows at the slight tilts of a phone in the hand
        private const val WIND_PER_TILT = 2.3f

        // The most it drifts, a slant of 54°, so that it never flies across
        private const val MAX_WIND = 1.4f
        private const val WIND_UPDATE_INTERVAL_S = 1.0 / 15

        // Gravity along the screen weaker than this, with the phone tilted back more than about 70°, leans the snow
        // less and less
        private const val FLAT_PULL = 0.35f

        // Readings further apart than this, as after the sensor was off, move the snow's tilt as much as this
        private const val MAX_TILT_GAP_S = 0.2

        // A change of the wind less than this, in parts of each flake's fall speed, leaves the snow's lines as they are
        private const val MIN_WIND_CHANGE = 0.01f

        private const val FRAME_RATE = 30f
        private const val DEFAULT_REFRESH_RATE = 60f
        private const val NANOS_PER_SECOND = 1_000_000_000.0
        private const val MILLIS_PER_SECOND = 1000
        private val FRAME_INTERVAL_NANOS = (NANOS_PER_SECOND / FRAME_RATE).toLong()

        // How long the snow takes to thicken to its full fall at the top as it begins
        private const val THICKENING_S = 2.0

        // How long the flakes of the snow that stops fall on before the few still on the screen fade, by when most
        // have fallen out
        private const val FALL_OUT_S = 9.0

        // How long those last flakes take to fade away, slowly, so they seem to melt
        private const val LAST_FLAKES_FADE_S = 4.0
        private const val FADE_IN_S = 0.3

        // How long a flake the snow drops for a narrower screen takes to fade away
        private const val DROPPED_FLAKE_FADE_S = 0.3

        // How far a flake wanders past the farthest point of its loop: the curve through the points goes up to a third
        // of their reach beyond them
        private const val WANDER_REACH = 4f / 3
        private const val WANDER_POINTS = 7

        // A spiraling flake circles faster than a swaying one sways
        private const val SPIRAL_PERIOD_SHARE = 0.6f

        // A spiraling flake circles less far along its fall than across it
        private const val SPIRAL_ALONG_SHARE = 0.8f
        private const val QUARTER_TURN = 0.25f

        // Over the header's backdrop the flakes fade out toward its bottom over this height, as the backdrop does
        private const val HEADER_FADE_DP = 16f

        // The most the composer's backdrop covers, at the bottom of the screen
        private const val FOOTER_OPACITY = AgentBottomFadeView.BOTTOM_ALPHA / 255f

        private const val DOT_SIDE_DP = 16f

        // The dot's opacity halfway out, in parts of 255
        private const val DOT_MIDDLE_ALPHA = 217
        private const val DOT_MIDDLE_STOP = 0.45f
        private const val CRYSTAL_SIDE_DP = 32f
        private const val CRYSTAL_LINE_DP = 1.8f

        // The crystal's arms end this far inside its image, so their round caps are not cut off
        private const val CRYSTAL_INSET_DP = 1.5f
        private const val FERN_CENTER_DP = 4.8f
        private val LIGHT_COLOR = Color.argb(255, 143, 179, 230)
        private val DARK_COLOR = Color.argb(153, 179, 194, 219)

        /**
         * How the phone leans within the screen's plane, from the pull of gravity [across] the screen and [up] it, in
         * parts of its full pull: the sine of the lean from upright, however far the screen is tilted back, so a phone
         * read in the hand leans as one held up does. It fades out as the phone lies flat, where gravity hardly pulls
         * along the screen and leans it nowhere.
         */
        private fun computeScreenTilt(across: Float, up: Float): Float {
            val pull = hypot(across, up)
            if (pull <= 0f) return 0f
            return across / pull * min(1f, pull / FLAT_PULL)
        }

        private fun makeFlake(): Flake {
            // Most flakes are far away and small, as a few big ones pass close by
            val depth = Random.nextFloat().pow(1.7f)
            val style = if (depth > 0.62f && Random.nextBoolean()) {
                if (Random.nextBoolean()) FlakeStyle.TUMBLING else FlakeStyle.SPINNING
            } else if (Random.nextFloat() < 0.3f) {
                FlakeStyle.SPIRALING
            } else {
                FlakeStyle.SWAYING
            }
            return Flake(
                depth = depth,
                style = style,
                shape = CrystalShape.entries.random(),
                x = Random.nextFloat(),
                fallPhase = Random.nextFloat(),
                swayPhase = Random.nextFloat(),
                swayHalfPeriod = pickRandom(1.4f, 2.6f),
                driftPhase = Random.nextFloat(),
                driftHalfPeriod = pickRandom(9f, 17f),
                spinDuration = pickRandom(7f, 14f) * if (Random.nextBoolean()) 1 else -1,
                tumbleDuration = pickRandom(2.6f, 4.2f),
                wanderPoints = FloatArray(WANDER_POINTS * 2) { pickRandom(-1f, 1f) },
                wanderDuration = pickRandom(6f, 10f),
                wanderPhase = Random.nextFloat(),
                entryChance = Random.nextFloat()
            )
        }

        private fun pickRandom(from: Float, to: Float) = from + Random.nextFloat() * (to - from)

        /**
         * A swing from -[amplitude] to [amplitude] and back, over twice [halfPeriod] seconds, eased at both ends, at
         * [time] seconds and [phase] parts of the way through it
         */
        private fun computeSwing(
            time: Double,
            amplitude: Float,
            halfPeriod: Float,
            phase: Float
        ): Float {
            val cycle = ((time / (2 * halfPeriod) + phase) % 1.0).toFloat()
            val share = if (cycle < 0.5f) cycle * 2 else 2 - cycle * 2
            val eased = share * share * (3 - 2 * share)
            return amplitude * (2 * eased - 1)
        }

        /**
         * The across ([axis] 0) or along ([axis] 1) place, at [share] of the way around the loop, on a smooth closed
         * curve through the flake's wander [points]: each stretch between two of them takes as long, so the flake moves
         * faster along the longer ones
         */
        private fun computeWander(points: FloatArray, share: Float, axis: Int): Float {
            val place = share * WANDER_POINTS
            val index = floor(place).toInt().coerceIn(0, WANDER_POINTS - 1)
            val progress = place - index
            fun point(offset: Int) =
                points[(index + offset + WANDER_POINTS) % WANDER_POINTS * 2 + axis]
            // A Catmull-Rom curve, which turns smoothly at every point, the one where the loop closes included
            val previous = point(-1)
            val from = point(0)
            val to = point(1)
            val next = point(2)
            val square = progress * progress
            val quadratic = (2 * previous - 5 * from + 4 * to - next) * square
            val cubic = (3 * from - previous - 3 * to + next) * square * progress
            return 0.5f * (2 * from + (to - previous) * progress + quadratic + cubic)
        }
    }
}
