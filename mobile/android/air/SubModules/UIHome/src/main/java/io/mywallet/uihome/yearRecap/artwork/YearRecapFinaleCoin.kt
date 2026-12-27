package io.mywallet.uihome.yearRecap.artwork

import android.graphics.Bitmap
import io.mywallet.uihome.yearRecap.glass.GlassBody
import io.mywallet.uihome.yearRecap.glass.GlassFrame
import io.mywallet.uihome.yearRecap.glass.GlassLine
import io.mywallet.uihome.yearRecap.glass.GlassMesh
import io.mywallet.uihome.yearRecap.glass.GlassMoment
import io.mywallet.uihome.yearRecap.glass.GlassPicture
import io.mywallet.uihome.yearRecap.glass.GlassPose
import io.mywallet.uihome.yearRecap.glass.GlassSnowbank
import io.mywallet.uihome.yearRecap.glass.GlassSnowbank.Swell
import io.mywallet.uihome.yearRecap.glass.GlassSurface
import io.mywallet.uihome.yearRecap.glass.GlassTint
import io.mywallet.uihome.yearRecap.glass.Vec2
import io.mywallet.uihome.yearRecap.glass.Vec3
import io.mywallet.uihome.yearRecap.glass.clamp
import io.mywallet.uihome.yearRecap.glass.coin
import io.mywallet.uihome.yearRecap.glass.heap
import io.mywallet.uihome.yearRecap.glass.mix
import io.mywallet.uihome.yearRecap.glass.settle

/** The snow on the coin, with the ornament's cap in the fold between its swells. */
private val SNOW = GlassSnowbank(
    depth = -3f,
    swells = listOf(
        Swell(Vec2(0f, 0f), Vec2(48f, 22f), 13.5f),
        Swell(Vec2(-41f, 1f), Vec2(37f, 21.5f), 18f),
        Swell(Vec2(39f, 0f), Vec2(36f, 19.5f), 14.5f)
    )
)
private const val TURN_DURATION = 1.7

/** In the coin's own points over its middle: the cap, which stands in the snow, and the eyelet over it. */
private const val CAP_HEIGHT = 138f
private const val CAP_RADIUS = 18f
private const val EYELET_HEIGHT = 171f
private const val EYELET_RADIUS = 10f

/** Where the string is tied, over the top of any screen. */
private const val KNOT_HEIGHT = 640f
private const val STRING_OPACITY = 0.6f

/**
 * A large coin with snow on its edge, hung as an ornament. It comes down on its string and turns around once on the
 * way. [logo] covers both faces of the coin.
 */
internal class YearRecapFinaleCoin(logo: Bitmap) {
    private val coin: GlassMesh = GlassMesh.coin()
    private val snow = GlassMesh.heap(SNOW)
    private val hanger = YearRecapHanger()
    private val picture = GlassPicture(logo)
    private val rim = GlassTint.ofEdge(logo) ?: GlassTint.BLUE

    /**
     * The middle of the coin hangs at [height] on the board, on a string that fades out toward the [top] of the screen.
     */
    fun addTo(frame: GlassFrame, moment: GlassMoment, height: Float, scale: Float, top: Float) {
        val turn = 360 * (moment.progress(0.0, TURN_DURATION) - 1)
        val drop = (KNOT_HEIGHT - height) * settle(moment.time, period = 1.5, damping = 4.8)
        val swing =
            1.6f * settle(moment.time, period = 2.6, damping = 0.9) + 0.9f * moment.sway(4.4)
        val knot = GlassPose(Vec3(0f, KNOT_HEIGHT + drop, 0f), roll = swing)
        val pose = knot.placing(
            GlassPose(
                Vec3(0f, height - KNOT_HEIGHT, 0f),
                yaw = turn - 14 + 9 * moment.sway(5.6) + moment.turn.x,
                pitch = 8 + moment.turn.y,
                roll = swing,
                scale = scale
            )
        )
        val coinPose = pose.placing(GlassPose(scale = RADIUS))
        // While the coin is over the screen, so is a short piece of the string
        val end = pose.point(Vec3(0f, TOP, 0f))
        val start =
            mix(end, knot.position, clamp((top - end.y) / (knot.position.y - end.y), 0.1f, 1f))
        frame.add(
            GlassLine(
                listOf(start, end),
                width = 1.5f,
                glow = 0.08f,
                opacity = STRING_OPACITY,
                startOpacity = 0f
            )
        )
        frame.add(hanger.eyelet(pose, EYELET_HEIGHT, EYELET_RADIUS))
        frame.add(hanger.cap(pose, CAP_HEIGHT, CAP_RADIUS))
        frame.add(GlassBody(coin, coinPose, rim, GlassSurface.ENAMEL, picture = picture))
        frame.add(GlassBody(snow, coinPose, GlassTint.SNOW, GlassSurface.SNOW))
    }

    companion object {
        const val RADIUS = 134f

        /** How far over the coin's middle its eyelet ends, at the full size. */
        const val TOP = EYELET_HEIGHT + EYELET_RADIUS
    }
}
