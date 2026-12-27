package io.mywallet.uihome.yearRecap.artwork

import io.mywallet.uihome.yearRecap.glass.GlassBody
import io.mywallet.uihome.yearRecap.glass.GlassMesh
import io.mywallet.uihome.yearRecap.glass.GlassPose
import io.mywallet.uihome.yearRecap.glass.GlassSurface
import io.mywallet.uihome.yearRecap.glass.GlassTint
import io.mywallet.uihome.yearRecap.glass.Vec2
import io.mywallet.uihome.yearRecap.glass.Vec3
import io.mywallet.uihome.yearRecap.glass.ring
import io.mywallet.uihome.yearRecap.glass.sculpture
import io.mywallet.uihome.yearRecap.glass.smoothCurve
import io.mywallet.uihome.yearRecap.glass.smoothstep
import kotlin.math.cos

/** The outline of an ornament's cap with a flared rim, for a radius of 1. */
private val CAP_PROFILE = listOf(
    Vec2(
        0f,
        0f
    ),
    Vec2(0.7f, 0f), Vec2(1f, 0.6f), Vec2(1f, 0.72f), Vec2(0.86f, 0.8f), Vec2(0.84f, 1.2f),
    Vec2(0.76f, 1.36f), Vec2(0.5f, 1.42f), Vec2(0f, 1.44f)
)
private const val CAP_FLUTES = 12f

/** The brass cap and the eyelet that ornaments hang by. */
internal class YearRecapHanger {
    private val capMesh = GlassMesh.sculpture(smoothCurve(CAP_PROFILE, 4)) { point, angle ->
        Vec2(
            point.x * (1 + 0.06f * smoothstep(0.6f, 0.9f, point.x) * cos(CAP_FLUTES * angle)),
            point.y
        )
    }
    private val eyeletMesh = GlassMesh.ring(width = 0.36f, depth = 0.36f)

    /** The cap of an ornament at [pose], standing at [height] over its middle. */
    fun cap(pose: GlassPose, height: Float, radius: Float) = makePart(capMesh, pose, height, radius)

    /** The eyelet of an ornament at [pose], its middle at [height] over the ornament's. */
    fun eyelet(pose: GlassPose, height: Float, radius: Float) =
        makePart(eyeletMesh, pose, height, radius)

    private fun makePart(mesh: GlassMesh, pose: GlassPose, height: Float, radius: Float) =
        GlassBody(
            mesh,
            pose.placing(GlassPose(Vec3(0f, height, 0f), scale = radius)),
            GlassTint.BRASS,
            GlassSurface.BRASS
        )
}
