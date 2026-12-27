package io.mywallet.uihome.yearRecap.artwork

import android.graphics.Bitmap
import io.mywallet.uihome.yearRecap.glass.GlassBody
import io.mywallet.uihome.yearRecap.glass.GlassFrame
import io.mywallet.uihome.yearRecap.glass.GlassMesh
import io.mywallet.uihome.yearRecap.glass.GlassMoment
import io.mywallet.uihome.yearRecap.glass.GlassPicture
import io.mywallet.uihome.yearRecap.glass.GlassPose
import io.mywallet.uihome.yearRecap.glass.GlassSurface
import io.mywallet.uihome.yearRecap.glass.GlassTint
import io.mywallet.uihome.yearRecap.glass.PI_F
import io.mywallet.uihome.yearRecap.glass.Vec3
import io.mywallet.uihome.yearRecap.glass.ball
import io.mywallet.uihome.yearRecap.glass.cylinder
import io.mywallet.uihome.yearRecap.glass.sheet
import io.mywallet.uihome.yearRecap.glass.smoothstep
import kotlin.math.max
import kotlin.math.sin

private const val POLE_HEIGHT = 92f
private const val POLE_RADIUS = 4f
private val POLE_POSE = GlassPose(Vec3(0f, POLE_HEIGHT / 2, 0f), scale = POLE_RADIUS)
private val POLE_STRETCH = Vec3(0f, POLE_HEIGHT / POLE_RADIUS - 2, 0f)

/** The ball on its top. */
private const val KNOB_RADIUS = 9f
private val KNOB_POSE =
    GlassPose(Vec3(0f, POLE_HEIGHT + 0.7f * KNOB_RADIUS, 0f), scale = KNOB_RADIUS)
private const val CLOTH_WIDTH = 98f
private const val CLOTH_HEIGHT = 64f
private const val CLOTH_THICKNESS = 0.9f
private val CLOTH_BLUE =
    GlassTint(Vec3(0.20f, 0.68f, 1f), Vec3(0f, 0.44f, 0.98f), Vec3(0f, 0.24f, 0.76f))

/**
 * How large the picture printed on the cloth is. What reaches its top and its bottom goes on to the edges of the cloth.
 */
private const val LOGO_SIZE = 64f
private const val WAVE_HEIGHT = 7.5f
private const val WAVE_LENGTH = 66f
private const val WAVE_PERIOD = 2.2

/**
 * How far up a wave goes for each step toward the viewer, as they look at it from a little above. The shader knows it
 * too.
 */
private const val WAVE_SLANT = 0.45f

/** Shapes of the cloth in one period of its wave. */
private const val WAVE_STEPS = 60

/**
 * A flag on a pole. It flies to [side], 1 for the right and -1 for the left. [logo] is a square picture with a white
 * logo on blue, whose white is printed on the cloth.
 */
internal class YearRecapFlag(private val side: Float, logo: Bitmap?) {
    private val pole = GlassMesh.cylinder(rounding = 0.36f)
    private val knob = GlassMesh.ball()

    /** The cloth at each step of its wave. */
    private val cloths = List(WAVE_STEPS) { makeCloth(it.toFloat() / WAVE_STEPS) }

    /** The edge of the cloth is inside the pole all the way down. */
    private val clothPose = GlassPose(
        Vec3(side * 1.5f, POLE_HEIGHT - 6 - CLOTH_HEIGHT / 2, 0f),
        yaw =
            -14 * side
    )
        .placing(GlassPose(Vec3(side * CLOTH_WIDTH / 2, 0f, 0f), scale = LOGO_SIZE / 2))
    private val picture = logo?.let { GlassPicture(it) }

    /** The pole stands on [foot]. */
    fun addTo(frame: GlassFrame, moment: GlassMoment, foot: Vec3, scale: Float) {
        val pose = GlassPose(foot, roll = side * (1.5f * moment.sway(4.0) - 3), scale = scale)
        frame.add(
            GlassBody(
                pole,
                pose.placing(POLE_POSE),
                GlassTint.SILVER,
                GlassSurface.SILVER,
                stretch = POLE_STRETCH
            )
        )
        frame.add(GlassBody(knob, pose.placing(KNOB_POSE), GlassTint.RED, GlassSurface.LACQUER))

        val step = (max(0.0, moment.time) / WAVE_PERIOD * WAVE_STEPS).toInt() % WAVE_STEPS
        frame.add(
            GlassBody(
                cloths[step],
                pose.placing(clothPose),
                CLOTH_BLUE,
                GlassSurface.SILK,
                picture = picture
            )
        )
    }

    /**
     * The cloth bent by waves at [phase] from 0 to 1, which gather from the pole on and lean as the cloth hangs. It
     * faces the viewer, and its measures are in halves of the logo.
     */
    private fun makeCloth(phase: Float) =
        GlassMesh.sheet(rows = 64, sides = 56, thickness = CLOTH_THICKNESS / (LOGO_SIZE / 2)) {
                across,
                along
            ->
            val distance = along * CLOTH_WIDTH
            val turn = 2 * PI_F * (distance / WAVE_LENGTH - phase)
            val folds = sin(turn + 0.7f * across) + 0.30f * sin(2 * turn + 1.9f * across + 0.9f)
            val wave = folds * WAVE_HEIGHT * smoothstep(-4f, 62f, distance)
            val height = side * across * CLOTH_HEIGHT / 2 - 5 * along * along + WAVE_SLANT * wave
            Vec3(side * (distance - CLOTH_WIDTH / 2), height, wave) / (LOGO_SIZE / 2)
        }
}
