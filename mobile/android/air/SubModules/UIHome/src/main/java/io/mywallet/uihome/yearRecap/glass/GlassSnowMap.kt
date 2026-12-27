package io.mywallet.uihome.yearRecap.glass

import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * How high over the smoothed shape of the body the border of the snow is, and which share of the snow's thickness an
 * edge of the body takes up at most where it stands out of that shape.
 */
private const val LIFT = 2f
private const val EDGE_SHARE = 0.65f

/**
 * How far behind the front of the body the snow goes on from its border, round as the front, how much narrower it gets
 * there, and at which angles of this curve the mesh has points.
 */
private const val SINKING = 8f
private const val NARROWING = 5f
private val UNDERSIDE_TURNS = floatArrayOf(0.7f, 1.35f)

/**
 * How far below its surroundings a hollow is where its shade is the darkest, and how long the normals are there. Their
 * length is how open a place is.
 */
private const val DEEPEST_HOLLOW = 3.5f
private const val SHADE_OPENNESS = 0.45f

/** The squares of shares of the whole thickness at which the mesh is cut, so that the round border is even. */
private val CUTS = floatArrayOf(0f, 0.05f, 0.18f, 0.42f, 0.75f)

/**
 * Snow on the front of a body, as a map of places [step] apart from [low] to [high], with x to the right and y up. Its
 * surface is one height toward the viewer over each place, so that it cannot fold or tear, whatever it lies on.
 */
internal class GlassSnowMap(low: Vec2, high: Vec2, val step: Float) {
    val origin = low
    val columns = ceil((high.x - low.x) / step).toInt() + 1
    val rows = ceil((high.y - low.y) / step).toInt() + 1

    /**
     * How far inside the border each place is, below 0 around the snow, row by row from the origin up. The border stays
     * a few places away from the ends of the map.
     */
    val insides = FloatArray(columns * rows) { Float.NEGATIVE_INFINITY }

    /** How far to the viewer the front of the body is there, 0 where there is none. */
    val ground = FloatArray(columns * rows)

    fun place(index: Int) = Vec2(getX(index), getY(index))

    private fun getX(index: Int) = origin.x + step * (index % columns)

    private fun getY(index: Int) = origin.y + step * (index / columns)

    /** How far each place is from a line through [points], [reach] where it is further. */
    fun getDistances(points: List<Vec2>, reach: Float): FloatArray {
        val squares = FloatArray(insides.size) { reach * reach }
        for (number in 1 until points.size) {
            val from = points[number - 1]
            val to = points[number]
            val wayX = to.x - from.x
            val wayY = to.y - from.y
            val length = max(wayX * wayX + wayY * wayY, 0.001f)
            val firstRow = max(0, ((min(from.y, to.y) - reach - origin.y) / step).toInt())
            val lastRow = min(rows - 1, ((max(from.y, to.y) + reach - origin.y) / step).toInt())
            val firstColumn = max(0, ((min(from.x, to.x) - reach - origin.x) / step).toInt())
            val lastColumn =
                min(columns - 1, ((max(from.x, to.x) + reach - origin.x) / step).toInt())
            for (row in firstRow..lastRow) {
                val up = origin.y + row * step - from.y
                for (column in firstColumn..lastColumn) {
                    val aside = origin.x + column * step - from.x
                    val share = min(1f, max(0f, (aside * wayX + up * wayY) / length))
                    val x = aside - share * wayX
                    val y = up - share * wayY
                    val index = row * columns + column
                    squares[index] = min(squares[index], x * x + y * y)
                }
            }
        }
        for (index in squares.indices) squares[index] = sqrt(squares[index])
        return squares
    }

    /** The snow, [thickness] thick from [rounding] inside its border on, and with a round border. */
    fun makeMesh(thickness: Float, rounding: Float): GlassMesh {
        // The square of a quarter circle has an even slope at the border and none at the top
        val squares = FloatArray(insides.size) { index ->
            val share = min(1f, insides[index] / rounding)
            if (share > 0) share * (2 - share) else max(-1f, 2 * share)
        }
        smooth(squares, 1)

        val bed = ground.copyOf()
        smooth(bed, 4)
        for (index in bed.indices) {
            val edge = ground[index] + 1 - EDGE_SHARE * thickness * max(0f, squares[index])
            bed[index] = max(bed[index] + LIFT, edge)
        }
        widen(bed, 2)
        smooth(bed, 1)

        val openness = bed.copyOf()
        smooth(openness, 4)
        for (index in openness.indices) {
            val hollow = smoothstep(0f, DEEPEST_HOLLOW, openness[index] - bed[index])
            openness[index] = mix(1f, SHADE_OPENNESS, hollow)
        }
        smooth(openness, 2)
        return Cutter(squares, bed, openness, thickness).cut()
    }

    /** Turns [values] into means over [reach] places to each side, three times, which is close to a bell. */
    private fun smooth(values: FloatArray, reach: Int) {
        repeat(3) {
            filter(values) { line, means ->
                val last = line.size - 1
                var sum = 0f
                for (place in -reach - 1 until reach) sum += line[min(max(place, 0), last)]
                for (index in line.indices) {
                    sum += line[min(index + reach, last)] - line[max(index - reach - 1, 0)]
                    means[index] = sum / (2 * reach + 1)
                }
            }
        }
    }

    /** Turns [values] into the highest of them over [reach] places to each side. */
    private fun widen(values: FloatArray, reach: Int) {
        filter(values) { line, highest ->
            for (index in line.indices) {
                var top = line[index]
                for (place in max(0, index - reach)..min(line.size - 1, index + reach)) {
                    top =
                        max(top, line[place])
                }
                highest[index] = top
            }
        }
    }

    /** Uses [change] on each row of [values] and then on each column of them. It takes a line and the one to fill. */
    private inline fun filter(
        values: FloatArray,
        change: (line: FloatArray, changed: FloatArray) -> Unit
    ) {
        val row = FloatArray(columns)
        val changedRow = FloatArray(columns)
        for (start in values.indices step columns) {
            values.copyInto(row, 0, start, start + columns)
            change(row, changedRow)
            changedRow.copyInto(values, start)
        }
        val column = FloatArray(rows)
        val changedColumn = FloatArray(rows)
        for (start in 0 until columns) {
            for (index in column.indices) column[index] = values[index * columns + start]
            change(column, changedColumn)
            for (index in column.indices) values[index * columns + start] = changedColumn[index]
        }
    }

    /**
     * Makes a mesh of the part of the map that is under snow. [squares] are those of shares of the whole thickness,
     * below 0 around the snow, which lies on [bed].
     */
    private inner class Cutter(
        private val squares: FloatArray,
        private val bed: FloatArray,
        private val openness: FloatArray,
        private val thickness: Float
    ) {
        private val builder = GlassMeshBuilder(squares.size)

        /** The numbers of the vertices over the places, -1 where there is none yet. */
        private val corners = IntArray(squares.size) { -1 }

        /** The vertices around a part of a triangle, clockwise where [isTurned]. */
        private val polygon = IntArray(5)
        private var polygonSize = 0
        private var isTurned = false

        fun cut(): GlassMesh {
            for (row in 1 until rows - 2) {
                for (column in 1 until columns - 2) {
                    val a = row * columns + column
                    val b = a + 1
                    val c = a + columns
                    val d = c + 1
                    if ((row + column) % 2 == 0) {
                        fill(a, b, d)
                        fill(a, d, c)
                    } else {
                        fill(a, b, c)
                        fill(b, d, c)
                    }
                }
            }
            return builder.build()
        }

        /** Fills the part under snow of a triangle, its places counter-clockwise, cut along lines of even thickness. */
        private fun fill(a: Int, b: Int, c: Int) {
            if (max(squares[a], max(squares[b], squares[c])) <= 0) return
            var low = a
            var middle = b
            var high = c
            isTurned = false
            if (squares[low] > squares[middle]) {
                low = middle.also { middle = low }
                isTurned = !isTurned
            }
            if (squares[middle] > squares[high]) {
                middle = high.also { high = middle }
                isTurned = !isTurned
            }
            if (squares[low] > squares[middle]) {
                low = middle.also { middle = low }
                isTurned = !isTurned
            }

            polygonSize = 0
            if (squares[low] > 0) extend(getCorner(low))
            var isPastMiddle = false
            for (square in CUTS) {
                if (square < squares[low] || square >= squares[high]) continue
                if (!isPastMiddle && squares[middle] <= square) {
                    isPastMiddle = true
                    if (polygonSize > 0) extend(getCorner(middle))
                }
                val from = if (isPastMiddle) middle else low
                val to = if (isPastMiddle) high else middle
                val long = getShare(square, low, high)
                val short = getShare(square, from, to)
                val left = addCorner(low, high, long)
                val right = addCorner(from, to, short)
                if (polygonSize == 0) {
                    var rimLeft = left
                    var rimRight = right
                    for (turn in UNDERSIDE_TURNS) {
                        val nextLeft = addCorner(low, high, long, turn)
                        val nextRight = addCorner(from, to, short, turn)
                        addTriangle(rimRight, rimLeft, nextLeft)
                        addTriangle(rimRight, nextLeft, nextRight)
                        rimLeft = nextLeft
                        rimRight = nextRight
                    }
                } else {
                    extend(right)
                    extend(left)
                    addPolygon()
                }
                polygonSize = 0
                extend(left)
                extend(right)
            }
            if (!isPastMiddle) extend(getCorner(middle))
            extend(getCorner(high))
            addPolygon()
        }

        private fun extend(vertex: Int) {
            polygon[polygonSize] = vertex
            polygonSize += 1
        }

        private fun addPolygon() {
            for (index in 1 until polygonSize - 1) {
                addTriangle(polygon[0], polygon[index], polygon[index + 1])
            }
        }

        private fun addTriangle(a: Int, b: Int, c: Int) {
            if (isTurned) builder.addTriangle(a, c, b) else builder.addTriangle(a, b, c)
        }

        private fun getShare(square: Float, from: Int, to: Int) =
            (square - squares[from]) / (squares[to] - squares[from])

        private fun getCorner(index: Int): Int {
            if (corners[index] < 0) corners[index] = addCorner(index, index, 0f)
            return corners[index]
        }

        /**
         * Adds a corner a [share] of the way from one place to another, on the snow or at a [turn] of its round
         * underside.
         */
        private fun addCorner(from: Int, to: Int, share: Float, turn: Float = 0f): Int {
            val outwardX = -0.5f * thickness * thickness * getSlopeX(squares, from, to, share)
            val outwardY = -0.5f * thickness * thickness * getSlopeY(squares, from, to, share)
            val bottom = mix(bed[from], bed[to], share)
            var x = mix(getX(from), getX(to), share)
            var y = mix(getY(from), getY(to), share)
            val z: Float
            val normalX: Float
            val normalY: Float
            val normalZ: Float
            if (turn > 0) {
                val length = max(sqrt(outwardX * outwardX + outwardY * outwardY), 0.001f)
                val sideX = outwardX / length
                val sideY = outwardY / length
                val inward = NARROWING * (1 - cos(turn))
                x -= inward * sideX
                y -= inward * sideY
                z = bottom - (bottom - min(ground[from], ground[to]) + SINKING) * sin(turn)
                normalX = sideX * cos(turn)
                normalY = sideY * cos(turn)
                normalZ = -sin(turn)
            } else {
                val height = thickness * sqrt(max(0f, mix(squares[from], squares[to], share)))
                z = bottom + height
                normalX = outwardX - height * getSlopeX(bed, from, to, share)
                normalY = outwardY - height * getSlopeY(bed, from, to, share)
                normalZ = height
            }
            val steepness =
                max(sqrt(normalX * normalX + normalY * normalY + normalZ * normalZ), 0.001f)
            val scale = mix(openness[from], openness[to], share) / steepness
            return builder.addVertex(x, y, z, normalX * scale, normalY * scale, normalZ * scale)
        }

        private fun getSlopeX(values: FloatArray, from: Int, to: Int, share: Float) =
            mix(values[from + 1] - values[from - 1], values[to + 1] - values[to - 1], share) /
                (2 * step)

        private fun getSlopeY(values: FloatArray, from: Int, to: Int, share: Float) = mix(
            values[from + columns] - values[from - columns],
            values[to + columns] - values[to - columns],
            share
        ) / (2 * step)
    }
}
