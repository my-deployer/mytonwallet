package io.mywallet.uihome.yearRecap.glass

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.nio.IntBuffer
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * A closed surface, wound counter-clockwise as seen from outside. [vertices] are points and outward normals one after
 * another, and [triangles] are the numbers of their corners.
 *
 * [sectors] are the ends of the triangles' equal parts around the y axis, from the back over the left side. Empty where
 * the mesh is always drawn whole.
 */
internal class GlassMesh(
    vertices: FloatArray,
    triangles: IntArray,
    private val sectors: IntArray = IntArray(0)
) {
    /** Points and outward normals, and the corners of the triangles, kept until the GPU has them. */
    var vertices: FloatBuffer? =
        copy(vertices.size) { asFloatBuffer().put(vertices).apply { flip() } }
        private set
    var triangles: IntBuffer? =
        copy(triangles.size) { asIntBuffer().put(triangles).apply { flip() } }
        private set
    val indexCount = triangles.size

    /** How far the mesh reaches from its middle across the screen. */
    val reach: Float

    init {
        var square = 0f
        for (start in vertices.indices step VERTEX_SIZE) {
            square =
                max(
                    square,
                    vertices[start] * vertices[start] + vertices[start + 1] * vertices[start + 1]
                )
        }
        reach = sqrt(square)
    }

    fun freeCopies() {
        vertices = null
        triangles = null
    }

    /**
     * Calls [draw] with the start and the number of the indices that an eye in the direction [way] from the mesh, in its
     * own space, can see: all but the sectors on its far side, which are fewer the higher the eye is.
     */
    inline fun forEachPart(way: Vec3, draw: (start: Int, count: Int) -> Unit) {
        if (sectorCount == 0) {
            draw(0, indexCount)
            return
        }
        var start = 0
        var end = 0
        for (index in 0 until sectorCount) {
            val from = if (index == 0) 0 else getSectorEnd(index - 1)
            if (!isSeen(index, way)) continue
            if (from != end) {
                if (end > start) draw(start, end - start)
                start = from
            }
            end = getSectorEnd(index)
        }
        if (end > start) draw(start, end - start)
    }

    val sectorCount get() = sectors.size

    fun getSectorEnd(index: Int) = sectors[index]

    fun isSeen(sector: Int, way: Vec3): Boolean {
        val angle = ((sector + 0.5f) / sectors.size - 0.5f) * 2 * PI_F
        return sin(angle) * way.x + cos(angle) * way.z > FAR_SIDE
    }

    /** The shapes are its extensions. */
    companion object {
        /** The numbers of a vertex: a point and its normal. */
        const val VERTEX_SIZE = 6

        /**
         * How far a sector of a mesh turns away from the eye, from 0 to -1, before it is left out. What is a little beyond
         * its edge still shows.
         */
        private const val FAR_SIDE = -0.55f

        private inline fun <T> copy(size: Int, fill: ByteBuffer.() -> T): T =
            ByteBuffer.allocateDirect(size * 4).order(ByteOrder.nativeOrder()).fill()
    }
}

/** A point of a surface and its outward normal, as long as the place is open. */
internal data class GlassSpot(val point: Vec3, val normal: Vec3)

/** Gathers the points and the triangles of a mesh. */
internal class GlassMeshBuilder(vertexCapacity: Int = 1024) {
    private var vertices = FloatArray(vertexCapacity * GlassMesh.VERTEX_SIZE)
    private var triangles = IntArray(vertexCapacity * 6)
    private var vertexLength = 0

    /** The number of the next vertex. */
    val vertexCount get() = vertexLength / GlassMesh.VERTEX_SIZE
    var indexCount = 0
        private set

    /** Returns the vertex's number. */
    fun addVertex(point: Vec3, normal: Vec3) =
        addVertex(point.x, point.y, point.z, normal.x, normal.y, normal.z)

    fun addVertex(
        x: Float,
        y: Float,
        z: Float,
        normalX: Float,
        normalY: Float,
        normalZ: Float
    ): Int {
        if (vertexLength + GlassMesh.VERTEX_SIZE > vertices.size) {
            vertices = vertices.copyOf(vertices.size * 2)
        }
        vertices[vertexLength] = x
        vertices[vertexLength + 1] = y
        vertices[vertexLength + 2] = z
        vertices[vertexLength + 3] = normalX
        vertices[vertexLength + 4] = normalY
        vertices[vertexLength + 5] = normalZ
        vertexLength += GlassMesh.VERTEX_SIZE
        return vertexCount - 1
    }

    fun addTriangle(a: Int, b: Int, c: Int) {
        if (indexCount + 3 > triangles.size) triangles = triangles.copyOf(triangles.size * 2)
        triangles[indexCount] = a
        triangles[indexCount + 1] = b
        triangles[indexCount + 2] = c
        indexCount += 3
    }

    /** Rings of the same number of points, each joined to the next. Every ring closes on itself. */
    fun addRings(rings: List<List<GlassSpot>>, isLoop: Boolean = false) {
        val start = vertexCount
        val sides = rings[0].size
        for (ring in rings) for (spot in ring) addVertex(spot.point, spot.normal)
        for (ring in 0 until if (isLoop) rings.size else rings.size - 1) {
            val next = (ring + 1) % rings.size
            for (side in 0 until sides) {
                val a = start + ring * sides + side
                val b = start + ring * sides + (side + 1) % sides
                val c = start + next * sides + side
                val d = start + next * sides + (side + 1) % sides
                addTriangle(a, b, c)
                addTriangle(b, d, c)
            }
        }
    }

    /** Closes a [ring] with a flat cap, which looks back along the way of the rings where [isFirst]. */
    fun addCap(ring: List<GlassSpot>, isFirst: Boolean) {
        val sides = ring.size
        val first = ring[0].point
        // Points far from one another, as those of a sharp corner lie in one place
        val normal =
            normalize(cross(ring[sides / 3].point - first, ring[2 * sides / 3].point - first)) *
                if (isFirst) -1f else 1f
        val middle =
            addVertex(
                ring.fold(Vec3.ZERO) { sum, spot ->
                    sum + spot.point
                } / sides.toFloat(),
                normal
            )
        for (spot in ring) addVertex(spot.point, normal)
        for (side in 0 until sides) {
            val a = middle + 1 + side
            val b = middle + 1 + (side + 1) % sides
            if (isFirst) addTriangle(middle, b, a) else addTriangle(middle, a, b)
        }
    }

    /** [sectors] are as those of [GlassMesh]. */
    fun build(sectors: IntArray = IntArray(0)) =
        GlassMesh(vertices.copyOf(vertexLength), triangles.copyOf(indexCount), sectors)
}
