package io.mywallet.uihome.yearRecap.artwork

import io.mywallet.uihome.yearRecap.glass.GlassBody
import io.mywallet.uihome.yearRecap.glass.GlassFrame
import io.mywallet.uihome.yearRecap.glass.GlassMesh
import io.mywallet.uihome.yearRecap.glass.GlassPose
import io.mywallet.uihome.yearRecap.glass.GlassSnowbank
import io.mywallet.uihome.yearRecap.glass.GlassSurface
import io.mywallet.uihome.yearRecap.glass.GlassTint
import io.mywallet.uihome.yearRecap.glass.PI_F
import io.mywallet.uihome.yearRecap.glass.Vec2
import io.mywallet.uihome.yearRecap.glass.Vec3
import io.mywallet.uihome.yearRecap.glass.stripe
import io.mywallet.uihome.yearRecap.glass.tube
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/** Where it sticks in the snow, leaning to the right. */
private val PLACE = Vec3(116f, 18f, 50f)
private const val ROLL = -12f
private const val YAW = 14f
private const val RADIUS = 6.4f

/**
 * How deep it is in the snow, how high its straight part is over it, how wide its hook bends and how far that comes
 * down.
 */
private const val DEPTH = 10f
private const val HEIGHT = 47f
private const val BEND = 14.5f
private const val DROP = 6.5f
private const val STRIPE_PITCH = 21.5f
private const val STRIPE_SHARE = 0.46f
private const val FLIGHT = 0.4

/**
 * It flies in from over the screen: how much farther to the right and nearer to the viewer it is there, and how far
 * over it.
 */
private const val WAY_RIGHT = 70f
private const val WAY_NEAR = 90f
private const val WAY_MARGIN = 60f

/** The snow it pushes up, half of which is under the surface. */
private val HEAP = GlassSnowbank(
    depth = 3f,
    swells = listOf(GlassSnowbank.Swell(Vec2(1f, 2f), Vec2(18f, 13f), 6.5f))
)

/** Up the straight part of the cane, over its hook to the right and down to its tip. The snow's surface is at 0. */
private val PATH = buildList {
    add(Vec3(0f, -DEPTH, 0f))
    add(Vec3(0f, HEIGHT / 2, 0f))
    for (step in 0..24) {
        val angle = step / 24f * PI_F
        add(Vec3(BEND * (1 - cos(angle)), HEIGHT + BEND * sin(angle), 0f))
    }
    add(Vec3(2 * BEND, HEIGHT - DROP, 0f))
}

/** A candy cane that flies in and sticks in the snow beside the boxes. */
internal class YearRecapCandyCane {
    private val cane: GlassMesh = GlassMesh.tube(PATH, RADIUS)
    private val stripe: GlassMesh = GlassMesh.stripe(PATH, RADIUS, STRIPE_PITCH, STRIPE_SHARE)
    private val heap = HEAP.makeMesh(segments = 64)

    /** Adds the cane over the [ground], [elapsed] seconds after it has started to fall from [top] on the screen. */
    fun addTo(frame: GlassFrame, ground: GlassPose, top: Float, elapsed: Double) {
        if (elapsed <= 0) return
        val fall = min(1.0, elapsed / FLIGHT).toFloat()
        val landed = max(0.0, elapsed - FLIGHT)
        val way =
            Vec3(WAY_RIGHT, top + WAY_MARGIN - ground.position.y, WAY_NEAR) * (1 - fall * fall)
        // It trembles after it has stuck
        val tremble = 9 * (exp(-6 * landed) * sin(24 * landed)).toFloat()
        val growth = min(1.0, landed / 0.2).toFloat()
        val pose = ground.placing(GlassPose(PLACE + way, yaw = YAW, roll = ROLL + tremble))
        frame.add(GlassBody(cane, pose, GlassTint.SUGAR, GlassSurface.LACQUER))
        frame.add(GlassBody(stripe, pose, GlassTint.RED, GlassSurface.LACQUER))
        frame.add(
            GlassBody(
                heap,
                ground.placing(GlassPose(PLACE, scale = growth)),
                GlassTint.SNOW,
                GlassSurface.SNOW,
                castsShadow = false
            )
        )
    }

    companion object {
        /** Whether it is over a [place] of the ground, x and z. */
        fun covers(place: Vec2) =
            abs(place.x - PLACE.x - BEND) < BEND + 2 * RADIUS && abs(place.y - PLACE.z) < 2 * RADIUS
    }
}
