package io.mywallet.uihome.yearRecap.glass

import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/** Closed lines with the figure to the left of the way along each. */
internal typealias GlassOutline = List<List<Vec2>>

/** Cells of a map across the longest side of a figure. */
private const val MAP_SIZE = 200

/** Cells around a figure on its map. */
private const val MAP_MARGIN = 2

/** The least points of a border that is worth drawing. */
private const val LEAST_BORDER = 5

/**
 * For each case of the corners of a cell that are inside, from the left lower one counter-clockwise, pairs of the sides
 * that the border comes in and goes out through, with the inside to its left. The sides go from the lower one
 * counter-clockwise.
 */
private val CELL_CROSSINGS = arrayOf(
    intArrayOf(),
    intArrayOf(0, 3),
    intArrayOf(1, 0),
    intArrayOf(1, 3),
    intArrayOf(2, 1),
    intArrayOf(0, 3, 2, 1),
    intArrayOf(2, 0),
    intArrayOf(2, 3),
    intArrayOf(3, 2),
    intArrayOf(0, 2),
    intArrayOf(1, 0, 3, 2),
    intArrayOf(1, 2),
    intArrayOf(3, 1),
    intArrayOf(0, 1),
    intArrayOf(3, 0),
    intArrayOf()
)

/** The two cases of opposite corners inside, and their sides where these corners are joined through the middle. */
private const val RISING_CORNERS = 5
private const val FALLING_CORNERS = 10
private val JOINED_RISING_CROSSINGS = intArrayOf(0, 1, 2, 3)
private val JOINED_FALLING_CROSSINGS = intArrayOf(3, 0, 1, 2)

/**
 * The border of a thick line along [line], [radius] to each side of it. The last point is joined to the first where
 * [isLoop].
 */
internal fun outlineLine(line: List<Vec2>, isLoop: Boolean, radius: Float): GlassOutline {
    val lines = listOf(line)
    val map = OutlineMap(lines, radius)
    val values = map.getDistances(lines, isLoop, radius + (MAP_MARGIN + 2) * map.step)
    for (index in values.indices) values[index] = radius - values[index]
    return map.traceBorders(values)
}

/** The figure without what is closer than [distance] to its border. */
internal fun insetOutline(outline: GlassOutline, distance: Float): GlassOutline {
    val map = OutlineMap(outline, 0f)
    val values = map.getDistances(outline, isLoop = true, distance + 2 * map.step)
    val insides = map.getInsides(outline)
    for (index in values.indices) {
        values[index] =
            (if (insides[index]) values[index] else -values[index]) - distance
    }
    return map.traceBorders(values)
}

/** Points about [step] apart along each closed line of [outline], without the lines that are too short for a few. */
internal fun resampleOutline(outline: GlassOutline, step: Float): GlassOutline =
    outline.mapNotNull { line ->
        val lengths = FloatArray(line.size + 1)
        for (index in line.indices) {
            lengths[index + 1] =
                lengths[index] + distance(line[index], line[(index + 1) % line.size])
        }
        val whole = lengths[line.size]
        val count = (whole / step).toInt()
        if (count < LEAST_BORDER) return@mapNotNull null
        var span = 0
        List(count) { index ->
            val length = whole * index / count
            while (lengths[span + 1] <= length) span++
            val share = (length - lengths[span]) / (lengths[span + 1] - lengths[span])
            mix(line[span], line[(span + 1) % line.size], share)
        }
    }

/**
 * Triangles that fill one figure with the holes in it, by the numbers of their corners, three to a triangle. The points
 * of [borders] are numbered one border after another.
 */
internal fun triangulate(borders: GlassOutline): IntArray {
    if (borders.isEmpty()) return IntArray(0)
    val corners = OutlineCorners(borders.flatten())
    val ring = corners.joinHoles(borders)
    val triangles = IntArray((ring.size - 2) * 3)
    var length = 0

    fun addTriangle(a: Int, b: Int, c: Int) {
        triangles[length++] = a
        triangles[length++] = b
        triangles[length++] = c
    }

    // Corners that no other point is in are cut off one after another
    var size = ring.size
    var index = 0
    var misses = 0
    while (size > 3 && misses < size) {
        index %= size
        val before = ring[(index + size - 1) % size]
        val corner = ring[index]
        val after = ring[(index + 1) % size]
        if (corners.isFree(before, corner, after, ring, size)) {
            addTriangle(before, corner, after)
            ring.copyInto(ring, index, index + 1, size)
            size--
            misses = 0
        } else {
            misses++
        }
        // Not next to the last one, which would make a fan of slivers
        index++
    }
    addTriangle(ring[0], ring[1], ring[2])
    return triangles.copyOf(length)
}

/** The way out of the figure at each point of a border. */
internal fun getOutward(border: List<Vec2>, index: Int): Vec2 {
    val way =
        normalize(
            border[(index + 1) % border.size] - border[(index + border.size - 1) % border.size]
        )
    return Vec2(way.y, -way.x)
}

/** The points of a figure's borders, by their numbers. */
private class OutlineCorners(points: List<Vec2>) {
    private val xs = FloatArray(points.size) { points[it].x }
    private val ys = FloatArray(points.size) { points[it].y }

    /** One closed line around the figure, which goes to each of its holes and back. */
    fun joinHoles(borders: GlassOutline): IntArray {
        var start = 0
        val rings = borders.map { border ->
            val first = start
            start += border.size
            IntArray(border.size) { first + it }
        }.sortedByDescending(::getArea).toMutableList()

        // Each hole is joined to the outer border by a cut between their points closest to each other, which crosses
        // nothing
        var ring = rings.removeAt(0)
        while (rings.isNotEmpty()) {
            var least = Float.POSITIVE_INFINITY
            var cutHole = 0
            var cutFrom = 0
            var cutTo = 0
            for (hole in rings.indices) {
                val border = rings[hole]
                for (from in ring.indices) {
                    for (to in border.indices) {
                        val x = xs[ring[from]] - xs[border[to]]
                        val y = ys[ring[from]] - ys[border[to]]
                        val square = x * x + y * y
                        if (square >= least) continue
                        least = square
                        cutHole = hole
                        cutFrom = from
                        cutTo = to
                    }
                }
            }
            val hole = rings.removeAt(cutHole)
            ring = ring.copyOfRange(0, cutFrom + 1) + hole.copyOfRange(cutTo, hole.size) +
                hole.copyOfRange(0, cutTo + 1) + ring.copyOfRange(cutFrom, ring.size)
        }
        return ring
    }

    /**
     * Whether the triangle at the corner [b] is in the figure and none of the first [size] points of [ring] is in it.
     */
    fun isFree(a: Int, b: Int, c: Int, ring: IntArray, size: Int): Boolean {
        if (getTurn(a, b, c) <= 0) return false
        for (index in 0 until size) {
            val point = ring[index]
            if (isSame(point, a) || isSame(point, b) || isSame(point, c)) continue
            if (getTurn(a, b, point) >= 0 && getTurn(b, c, point) >= 0 &&
                getTurn(c, a, point) >= 0
            ) {
                return false
            }
        }
        return true
    }

    private fun getArea(ring: IntArray): Float {
        var area = 0f
        for (index in 1 until ring.size - 1) area += getTurn(ring[0], ring[index], ring[index + 1])
        return area
    }

    private fun getTurn(a: Int, b: Int, c: Int) =
        (xs[b] - xs[a]) * (ys[c] - ys[a]) - (ys[b] - ys[a]) * (xs[c] - xs[a])

    private fun isSame(a: Int, b: Int) = xs[a] == xs[b] && ys[a] == ys[b]
}

/** A square grid over [lines] and [reach] around them. Its points are numbered row by row from the lowest one up. */
private class OutlineMap(lines: GlassOutline, reach: Float) {
    /** Between two points next to each other. */
    val step: Float
    private val originX: Float
    private val originY: Float
    private val columns: Int
    private val rows: Int

    init {
        var lowX = Float.POSITIVE_INFINITY
        var lowY = Float.POSITIVE_INFINITY
        var highX = Float.NEGATIVE_INFINITY
        var highY = Float.NEGATIVE_INFINITY
        for (line in lines) {
            for ((x, y) in line) {
                lowX = min(lowX, x)
                lowY = min(lowY, y)
                highX = max(highX, x)
                highY = max(highY, y)
            }
        }
        step = (max(highX - lowX, highY - lowY) + 2 * reach) / MAP_SIZE
        val margin = reach + MAP_MARGIN * step
        originX = lowX - margin
        originY = lowY - margin
        columns = ceil((highX - lowX + 2 * margin) / step).toInt() + 1
        rows = ceil((highY - lowY + 2 * margin) / step).toInt() + 1
    }

    /**
     * How far each point is from the nearest of [lines], [reach] where it is further. The last point of a line is
     * joined to the first where [isLoop].
     */
    fun getDistances(lines: GlassOutline, isLoop: Boolean, reach: Float): FloatArray {
        val squares = FloatArray(columns * rows)
        squares.fill(reach * reach)
        for (line in lines) {
            for (index in 0 until if (isLoop) line.size else line.size - 1) {
                lowerSquares(squares, line[index], line[(index + 1) % line.size], reach)
            }
        }
        for (index in squares.indices) squares[index] = sqrt(squares[index])
        return squares
    }

    /** Puts the squares of the distances from a straight line where they are less than those in [squares]. */
    private fun lowerSquares(squares: FloatArray, from: Vec2, to: Vec2, reach: Float) {
        val wayX = to.x - from.x
        val wayY = to.y - from.y
        val length = max(wayX * wayX + wayY * wayY, 1e-12f)
        val lowColumn = max(0, floor((min(from.x, to.x) - reach - originX) / step).toInt())
        val highColumn =
            min(columns, ceil((max(from.x, to.x) + reach - originX) / step).toInt() + 1)
        val lowRow = max(0, floor((min(from.y, to.y) - reach - originY) / step).toInt())
        val highRow = min(rows, ceil((max(from.y, to.y) + reach - originY) / step).toInt() + 1)
        for (row in lowRow until highRow) {
            val up = originY + row * step - from.y
            for (column in lowColumn until highColumn) {
                val aside = originX + column * step - from.x
                val share = min(1f, max(0f, (aside * wayX + up * wayY) / length))
                val x = aside - share * wayX
                val y = up - share * wayY
                val square = x * x + y * y
                val index = row * columns + column
                if (square < squares[index]) squares[index] = square
            }
        }
    }

    /** Whether each point is in the figure, by how many borders a way from the left to it crosses. */
    fun getInsides(outline: GlassOutline): BooleanArray {
        val insides = BooleanArray(columns * rows)
        for (row in 0 until rows) {
            val y = originY + row * step
            for (border in outline) {
                for (index in border.indices) {
                    val from = border[index]
                    val to = border[(index + 1) % border.size]
                    if ((from.y <= y) == (to.y <= y)) continue
                    val x = from.x + (to.x - from.x) * (y - from.y) / (to.y - from.y)
                    for (column in max(0, ceil((x - originX) / step).toInt()) until columns) {
                        val place = row * columns + column
                        insides[place] = !insides[place]
                    }
                }
            }
        }
        return insides
    }

    /** The lines where [values] of the points go through 0, with those above it to the left. */
    fun traceBorders(values: FloatArray): GlassOutline {
        // Each side of a cell has a number, twice that of its first point, and one more for an upright one
        val next = IntArray(2 * values.size) { -1 }
        val starts = IntArray(next.size)
        var startCount = 0
        val corners = IntArray(4)
        val sides = IntArray(4)
        for (row in 0 until rows - 1) {
            for (column in 0 until columns - 1) {
                val index = row * columns + column
                corners[0] = index
                corners[1] = index + 1
                corners[2] = index + columns + 1
                corners[3] = index + columns
                var kind = 0
                for (bit in 0 until 4) if (values[corners[bit]] > 0) kind = kind or (1 shl bit)
                val crossings = getCrossings(kind, values, corners)
                sides[0] = 2 * index
                sides[1] = 2 * (index + 1) + 1
                sides[2] = 2 * (index + columns)
                sides[3] = 2 * index + 1
                for (crossing in crossings.indices step 2) {
                    val side = sides[crossings[crossing]]
                    next[side] = sides[crossings[crossing + 1]]
                    starts[startCount++] = side
                }
            }
        }

        val lines = ArrayList<List<Vec2>>()
        for (index in 0 until startCount) {
            var side = starts[index]
            if (next[side] < 0) continue
            val line = ArrayList<Vec2>()
            while (next[side] >= 0) {
                line += getCrossing(side, values)
                val following = next[side]
                next[side] = -1
                side = following
            }
            lines.add(line)
        }
        return lines
    }

    private fun getCrossings(kind: Int, values: FloatArray, corners: IntArray): IntArray {
        val isOpposite = kind == RISING_CORNERS || kind == FALLING_CORNERS
        if (!isOpposite || corners.sumOf { values[it].toDouble() } <= 0) return CELL_CROSSINGS[kind]
        return if (kind == RISING_CORNERS) JOINED_RISING_CROSSINGS else JOINED_FALLING_CROSSINGS
    }

    /** Where on a [side] of a cell the values go through 0. */
    private fun getCrossing(side: Int, values: FloatArray): Vec2 {
        val from = side shr 1
        val isUpright = (side and 1) == 1
        val to = from + if (isUpright) columns else 1
        val share = values[from] / (values[from] - values[to])
        val column = from % columns + if (isUpright) 0f else share
        val row = from / columns + if (isUpright) share else 0f
        return Vec2(originX + column * step, originY + row * step)
    }
}
