package io.mywallet.uihome.yearRecap.glass

/** A part of a frame, with its places given in the frame's own space. */
internal sealed interface GlassItem {
    /** The same item with its places moved from the space of [pose] into the space that the pose is in. */
    fun placedIn(pose: GlassPose): GlassItem
}

/**
 * What a scene shows at one moment, from the farthest item to the nearest. Lengths are in points; the origin is the
 * middle of the artwork's area, y points up and z toward the viewer.
 */
internal class GlassFrame {
    val items = ArrayList<GlassItem>()

    /** Up to four of them light the bodies. */
    val lamps = ArrayList<GlassLamp>()

    /** How far above the origin the light behind the artwork stands. */
    var glowHeight = 0f

    fun add(item: GlassItem) {
        items.add(item)
    }

    fun add(lights: List<GlassLight>) = add(GlassLights(lights))

    fun add(light: GlassLight) = add(GlassLights(listOf(light)))

    /** Adds all that [frame] has, with its places given in the space of [pose]. */
    fun add(frame: GlassFrame, pose: GlassPose) {
        frame.items.mapTo(items) { it.placedIn(pose) }
        frame.lamps.mapTo(lamps) { it.copy(position = pose.point(it.position)) }
    }
}

/** A light inside the scene, such as a flame, that colors the bodies around it. [reach] is how far its light goes. */
internal data class GlassLamp(
    val position: Vec3,
    val reach: Float,
    val color: Vec3,
    val strength: Float = 1f
)

/** Makes a body more and more transparent from the place [end] in its own space to [start], down to [opacity]. */
internal class GlassFade(val start: Vec2, val end: Vec2, val opacity: Float)

internal data class GlassBody(
    val mesh: GlassMesh,
    val pose: GlassPose = GlassPose(),
    val tint: GlassTint,
    val surface: GlassSurface = GlassSurface.PAINT,
    /** How much longer the mesh is along its own axes; its rounded ends keep their shape. */
    val stretch: Vec3 = Vec3.ZERO,
    val opacity: Float = 1f,
    /** From 0 to 1, how much the body shines by itself. */
    val light: Float = 0f,
    /** The scale at rest of a body that grows, so that its grain grows with it. */
    val restScale: Float? = null,
    /**
     * A picture from -1 to 1 of the mesh's own space: a round one on both faces of an enamel coin, or a white one on
     * silk.
     */
    val picture: GlassPicture? = null,
    val castsShadow: Boolean = true,
    val fade: GlassFade? = null
) : GlassItem {
    override fun placedIn(pose: GlassPose) = copy(pose = pose.placing(this.pose))
}

/** White figures, flat as a page's texts or standing out of a body. */
internal data class GlassFigures(
    val text: GlassText,
    val pose: GlassPose = GlassPose(),
    val light: Vec3 = Vec3.ONE,
    /** The sides away from the lamp. */
    val dark: Vec3 = DARK,
    /**
     * How deep the figures stand, in the text's points, with rounded edges and a shadow; at 0 they are flat and of one
     * color. Deep ones need a text that is raised.
     */
    val depth: Float = 0f,
    val opacity: Float = 1f
) : GlassItem {
    override fun placedIn(pose: GlassPose) = copy(pose = pose.placing(this.pose))

    private companion object {
        val DARK = Vec3(0.62f, 0.75f, 0.98f)
    }
}

/** Lights that are drawn at once. */
internal class GlassLights(val lights: List<GlassLight>) : GlassItem {
    override fun placedIn(pose: GlassPose) = GlassLights(lights.map { it.placedIn(pose) })
}

/** A shape of light facing the viewer. */
internal class GlassLight private constructor(
    val position: Vec3,
    val size: Float,
    val color: Vec3,
    val opacity: Float,
    /** The numbers that `light.vert` takes. */
    val kind: Float,
    val turn: Float,
    val time: Float,
    val shape: Float
) {
    /** The shader knows them by their order. */
    enum class Kind { DOT, RING, GLOW, FLAME, RAY, FLAKE }

    /**
     * [size] is the shape's height and width, and the length of a ray; [turn] is in degrees; a flame waves with [time].
     */
    constructor(
        kind: Kind,
        position: Vec3,
        size: Float,
        color: Vec3 = Vec3.ONE,
        opacity: Float = 1f,
        turn: Float = 0f,
        time: Float = 0f,
        slenderness: Float = 1f
    ) : this(
        position,
        size,
        color,
        opacity,
        kind.ordinal.toFloat(),
        turn * PI_F / 180,
        time,
        slenderness
    )

    /** With its place given in the space of [pose]. It keeps facing the viewer. */
    fun placedIn(pose: GlassPose) =
        GlassLight(pose.point(position), size, color, opacity, kind, turn, time, shape)

    companion object {
        /**
         * A snowflake, turned in its plane by [turn] and tumbling by [tumble] over an axis across it at the angle [axis],
         * all in radians.
         */
        fun flake(
            position: Vec3,
            size: Float,
            opacity: Float,
            turn: Float,
            tumble: Float,
            axis: Float
        ) = GlassLight(
            position,
            size,
            Vec3.ONE,
            opacity,
            Kind.FLAKE.ordinal.toFloat(),
            turn,
            tumble,
            axis
        )
    }
}

/** A glowing line through [points]. */
internal data class GlassLine(
    val points: List<Vec3>,
    val width: Float = 3f,
    val color: Vec3 = Vec3.ONE,
    val glow: Float = 0.5f,
    val opacity: Float = 1f,
    /** How much of the opacity the line has at its first point, from where it gathers toward the last one. */
    val startOpacity: Float = 1f
) : GlassItem {
    override fun placedIn(pose: GlassPose) = copy(points = points.map(pose::point))
}
