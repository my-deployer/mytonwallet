package io.mywallet.uihome.yearRecap.artwork

import io.mywallet.uihome.yearRecap.glass.GlassMesh
import io.mywallet.uihome.yearRecap.glass.GlassSnowMap
import io.mywallet.uihome.yearRecap.glass.GlassSnowbank
import io.mywallet.uihome.yearRecap.glass.Vec2
import io.mywallet.uihome.yearRecap.glass.Vec3
import io.mywallet.uihome.yearRecap.glass.clamp
import io.mywallet.uihome.yearRecap.glass.distance
import io.mywallet.uihome.yearRecap.glass.length
import io.mywallet.uihome.yearRecap.glass.lengthSquared
import io.mywallet.uihome.yearRecap.glass.mix
import io.mywallet.uihome.yearRecap.glass.smoothstep
import io.mywallet.uihome.yearRecap.glass.surface
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/** The ridge follows the balance between these heights. */
private const val RIDGE_BOTTOM = -36f
private const val RIDGE_TOP = 142f

/** The share of the highest balance that the ridge's height covers at least, so that a steady balance looks steady. */
private const val SMALLEST_RANGE = 0.3f

/** How much of the height a steady balance leaves free is above it. */
private const val SPARE_HEIGHT_SHARE = 0.4f
private const val SAMPLE_COUNT = 240

/** How much of the year blends into each moment of the ridge, and how wide the summit is. */
private const val SMOOTHING = 0.038f
private const val SUMMIT_WIDTH = 0.042f
private const val LINE_POINT_COUNT = 360

/** The least distance between two spurs on the ridge. */
private const val SPUR_GAP = 70f

/**
 * How deep a spur is at the foot and how far an end of the mountain spreads aside there, at the foot's own height and
 * for each point that the ridge rises over it.
 */
private const val LEAST_SPUR_REACH = 88f
private const val SPUR_REACH_RISE = 0.22f
private const val LEAST_END_REACH = 26f
private const val END_REACH_RISE = 0.06f

/** How much of the snowbank is in front of a spur's foot at least. */
private const val SPUR_COVER = 18f

/** How far aside the outer spurs turn on their way down, and how deep the back is next to the front. */
private const val SPUR_FAN = 12f
private const val BACK_SHARE = 0.5f

/** How far the knots stray aside, in points, and up and out, in shares of the mountain's height and depth. */
private const val STRAYING_ASIDE = 5f
private const val STRAYING_UP = 0.05f
private const val STRAYING_OUT = 0.05f

/** How steeply a dip in the ridge goes down to the front. */
private const val DIP_SLOPE = 0.35f

/** Points along each side of a face. The ground of the snow needs a multiple of [GROUND_RING_STEP] down it. */
private const val ACROSS_STEPS = 14
private const val DOWN_STEPS = 15
private const val GROUND_RING_STEP = 3

/** How thick the snow is, how far from its border it is that thick, and the step of the map of it, in points. */
private const val SNOW_THICKNESS = 13f
private const val SNOW_ROUNDING = 15f
private const val SNOW_STEP = 3f

/** How far over the ridge the line of light runs, on the snow, and how far past it the snow goes. */
private const val CREST_RISE = 6.5f
private const val CREST_BRIM = 2f

/**
 * How far down from the line snow lies everywhere, across it, as a share of how high the ridge is on average and at
 * least.
 */
private const val BAND_SHARE = 0.18f
private const val LEAST_BAND = 25f

/**
 * Tongues of snow down the spurs: the rows of faces where they end and how much that varies, and half their width, as a
 * share of their length and at least and at most, and how much wider they are at the ridge.
 */
private const val TONGUE_END = 1.8f
private const val TONGUE_STRAYING = 0.45f
private const val TONGUE_WIDTH_SHARE = 0.34f
private const val LEAST_TONGUE_WIDTH = 25f
private const val MOST_TONGUE_WIDTH = 34f
private const val TONGUE_SPREAD = 1.3f

/** How far under the line in the higher one of the valleys next to it a tongue ends at least. */
private const val TONGUE_DROP = 29f

/** Over which difference in distance the band and the tongues blend, and the tongues with one another. */
private const val SNOW_BLEND = 24f
private const val TONGUE_BLEND = 80f

/**
 * A mountain of ice with snow on its upper part, whose ridge follows [points]: two or more of the year's balances with
 * time and share of the highest balance from 0 to 1.
 *
 * It has flat faces between knots, which stand out on its spurs and lie back in the valleys between them.
 */
internal class YearRecapMountain(points: List<Vec2>) {
    /** Heights at even steps from the mountain's left to its right. */
    private val ridge = makeRidge(points)

    /** From the left to the right. */
    private val columns = findTops().let { tops ->
        listOf(Column(tops[0], 0f)) + tops.zipWithNext().flatMap { (from, to) ->
            FACE_COLUMNS.map { Column(mix(from, to, it.share), it.valley) }
        }
    }

    /**
     * The knots of its front and then of its back, around it from the left to the right and back, row by row from the
     * ridge.
     */
    private val knots = FACE_ROWS.indices.map { row ->
        val front = columns.indices.map { makeKnot(it, row) }
        // The back is as the front without its ends, a mirror of it that is not as deep
        front +
            front.subList(1, front.lastIndex).asReversed().map {
                Vec3(it.x, it.y, -BACK_SHARE * it.z)
            }
    }

    /** Points at even steps along the ridge, on top of the snow, for the line of light. */
    val line: List<Vec3>

    /** Which of the line's points is over the [summit]. */
    val summitIndex: Int

    /** The highest place of the ridge itself. */
    val summit: Vec3
    val ice: GlassMesh
    val snow: GlassMesh

    init {
        val places = makeLine(ridge)
        summitIndex = places.indices.maxBy { places[it].y }
        summit = places[summitIndex]
        line = places.map { Vec3(it.x, it.y + CREST_RISE, it.z) }

        val rings = makeRings()
        ice = GlassMesh.surface(rings)
        snow = makeSnow(rings).makeMesh(SNOW_THICKNESS, SNOW_ROUNDING)
    }

    /** Where spurs run down from the ridge: its ends and its highest places that are far enough from one another. */
    private fun findTops(): List<Float> {
        val tops = mutableListOf(-RIDGE_REACH, RIDGE_REACH)
        for (index in ridge.indices.sortedByDescending { ridge[it] }) {
            val x = getRidgePlace(index)
            if (tops.all { abs(it - x) >= SPUR_GAP }) tops.add(x)
        }
        return tops.sorted()
    }

    private fun makeKnot(index: Int, row: Int): Vec3 {
        val column = columns[index]
        val face = FACE_ROWS[row]
        val down = 1 - face.height
        val top = getHeight(column.x)
        val rise = top - FOOT_HEIGHT
        val depth = min(LEAST_SPUR_REACH + SPUR_REACH_RISE * rise, column.bankReach - SPUR_COVER)
        // The ridge and the foot keep their heights
        val up = if (row == 0 || row == FACE_ROWS.lastIndex) {
            0f
        } else {
            STRAYING_UP * getChance(index, row)
        }
        val y = FOOT_HEIGHT + rise * (face.height + up)
        if (index == 0 || index == columns.lastIndex) {
            val aside = getEndReach(top) * down
            return Vec3(column.x + (if (column.x < 0) -aside else aside), y, 0.12f * depth * down)
        }
        if (row == 0) return Vec3(column.x, y, 0f)
        val aside =
            SPUR_FAN * column.x / RIDGE_REACH * down + STRAYING_ASIDE * getChance(index, row + 20)
        val out =
            mix(face.spur, face.valley, column.valley) + STRAYING_OUT * getChance(index, row + 40)
        return Vec3(column.x + aside, y, depth * out)
    }

    /** Rings of points on the faces, from the foot up. */
    private fun makeRings(): List<List<Vec3>> {
        val rows = (FACE_ROWS.size - 1) * DOWN_STEPS
        val sides = knots[0].size * ACROSS_STEPS
        return List(rows + 1) { ring ->
            val row = (rows - ring).toFloat() / DOWN_STEPS
            List(sides) { side -> getPoint(side.toFloat() / ACROSS_STEPS, row) }
        }
    }

    /**
     * The snow on the faces with these [rings], under the line of light along the ridge: a band along the line and
     * tongues down the spurs, grown into one another.
     */
    private fun makeSnow(rings: List<List<Vec3>>): GlassSnowMap {
        val crest = line.map { it.xy }
        val tongues = makeTongues(crest)
        // The upper border goes on from the line down the outer edges of the mountain
        val feet = knots.last()
        val path = listOf(feet[0].xy) + crest + listOf(feet[columns.lastIndex].xy)

        val rise = ridge.sum() / ridge.size - FOOT_HEIGHT
        val band = max(BAND_SHARE * rise, LEAST_BAND)
        val bottom =
            min(crest.minOf { it.y } - band, tongues.minOf { it.end.y - it.width }) - SNOW_BLEND / 2
        val margin = CREST_BRIM + 4 * SNOW_STEP
        val map = GlassSnowMap(
            Vec2(path.first().x, bottom) - margin,
            Vec2(path.last().x, crest.maxOf { it.y }) + margin,
            SNOW_STEP
        )
        fillGround(map, rings)

        val toLine = map.getDistances(crest, band + SNOW_BLEND)
        val toBorder = map.getDistances(path, SNOW_ROUNDING)
        var next = 1
        for (column in 0 until map.columns) {
            val x = map.origin.x + map.step * column
            while (next < path.lastIndex && path[next].x < x) next++
            val from = path[next - 1]
            val to = path[next]
            val top = mix(from.y, to.y, clamp((x - from.x) / max(to.x - from.x, 0.001f), 0f, 1f))
            for (row in 0 until map.rows) {
                val index = row * map.columns + column
                val y = map.origin.y + map.step * row
                val isUnder = y < top
                if (!isUnder && toBorder[index] >= SNOW_ROUNDING) continue
                var inTongues = Float.NEGATIVE_INFINITY
                for (tongue in tongues) {
                    inTongues =
                        join(inTongues, tongue.getInside(x, y), TONGUE_BLEND)
                }
                val inside = join(band - toLine[index], inTongues, SNOW_BLEND)
                map.insides[index] =
                    min(inside, CREST_BRIM + (if (isUnder) toBorder[index] else -toBorder[index]))
            }
        }
        return map
    }

    private fun makeTongues(crest: List<Vec2>): List<Tongue> {
        val spurs = columns.indices.filter { columns[it].valley == 0f }
        // The lowest place of the line between each spur and the next one
        val valleys = spurs.zipWithNext { from, to ->
            crest.filter { it.x in columns[from].x..columns[to].x }.minOf { it.y }
        }
        return spurs.mapIndexed { number, index ->
            val top = knots[0][index].xy
            val isInner = number > 0 && number < valleys.size
            var end = getPoint(
                index.toFloat(),
                TONGUE_END + TONGUE_STRAYING * getChance(index, 9)
            ).xy
            if (isInner) {
                end =
                    Vec2(end.x, min(end.y, max(valleys[number - 1], valleys[number]) - TONGUE_DROP))
            }
            val way = end - top
            val wayLength = length(way)
            val width = clamp(TONGUE_WIDTH_SHARE * wayLength, LEAST_TONGUE_WIDTH, MOST_TONGUE_WIDTH)
            if (isInner) return@mapIndexed Tongue(top, end - way / wayLength * width, width)
            // Along the outer edge on this side of it, from the end of the line or the slope next to it, whichever is
            // higher
            val aside = if (number == 0) width else -width
            Tongue(
                Vec2(top.x + aside, max(top.y, getHeight(top.x + aside))),
                end + Vec2(aside, width),
                width
            )
        }
    }

    /** Makes the front of the faces the ground of [map]. */
    private fun fillGround(map: GlassSnowMap, rings: List<List<Vec3>>) {
        // Down the faces under each column, from the rings that have all knots
        val ways = List(map.columns) { ArrayList<GroundPlace>() }
        val sides = (columns.size - 1) * ACROSS_STEPS
        for (number in rings.lastIndex downTo 0 step GROUND_RING_STEP) {
            val ring = rings[number]
            var side = 0
            for (column in ways.indices) {
                val x = map.origin.x + map.step * column
                if (x < ring[0].x || x > ring[sides].x) continue
                while (side < sides - 1 && ring[side + 1].x < x) side++
                val from = ring[side]
                val to = ring[side + 1]
                val share = (x - from.x) / max(to.x - from.x, 0.001f)
                ways[column].add(GroundPlace(mix(from.y, to.y, share), mix(from.z, to.z, share)))
            }
        }
        for (column in ways.indices) {
            for ((from, to) in ways[column].zipWithNext()) {
                val low = (min(from.height, to.height) - map.origin.y) / map.step
                val high = (max(from.height, to.height) - map.origin.y) / map.step
                if (to.height == from.height || high < 0) continue
                for (row in max(0, ceil(low).toInt())..high.toInt()) {
                    val height = map.origin.y + map.step * row
                    val share = (height - from.height) / (to.height - from.height)
                    val place = row * map.columns + column
                    map.ground[place] = max(map.ground[place], mix(from.depth, to.depth, share))
                }
            }
        }
    }

    /** A point of the faces, [column] and [row] counted in knots around the mountain and down from its ridge. */
    private fun getPoint(column: Float, row: Float): Vec3 {
        val left = column.toInt()
        val top = min(row.toInt(), knots.size - 2)
        val right = (left + 1) % knots[0].size
        val x = column - left
        val y = row - top
        val a = knots[top][left]
        val b = knots[top][right]
        val c = knots[top + 1][left]
        val d = knots[top + 1][right]
        // Two flat faces in every square between knots
        val point = if ((left + top) % 2 == 0) {
            if (x + y < 1) {
                a + (b - a) * x + (c - a) * y
            } else {
                d + (c - d) * (1 - x) + (b - d) * (1 - y)
            }
        } else {
            if (x > y) a + (b - a) * x + (d - b) * y else a + (d - c) * x + (c - a) * y
        }
        var height = point.y
        // The upper faces end in the ridge itself
        if (top == 0) height += (getHeight(mix(a.x, b.x, x)) - mix(a.y, b.y, x)) * (1 - y)
        // A dip or a steep slope goes on from the ridge to the front and the back of the mountain, which rise over it
        // otherwise
        height = min(height, getHeight(point.x) - DIP_SLOPE * abs(point.z))
        return Vec3(point.x, height, point.z)
    }

    /** The height of the ridge, and of the outer edges that go down from its ends. */
    private fun getHeight(x: Float): Float {
        if (abs(x) >= RIDGE_REACH) {
            val end = if (x < 0) ridge.first() else ridge.last()
            return mix(end, FOOT_HEIGHT, (abs(x) - RIDGE_REACH) / getEndReach(end))
        }
        val place = clamp((x / RIDGE_REACH + 1) / 2, 0f, 1f) * SAMPLE_COUNT
        val index = min(place.toInt(), SAMPLE_COUNT - 1)
        return mix(ridge[index], ridge[index + 1], place - index)
    }

    /**
     * A row of knots from the ridge down to the foot: how high it is, how far out the spurs are there and how far the
     * valleys between them, in shares of the mountain's height and of its depth.
     */
    private class FaceRow(val height: Float, val spur: Float, val valley: Float)

    /**
     * A column of knots between two spurs: which share of the way from one to the next it is at, and how far it lies
     * back from 0 on a spur to 1 in a valley.
     */
    private class FaceColumn(val share: Float, val valley: Float)

    /** A place on the ridge, 0 on a spur to 1 in a [valley], and how far to the viewer the snowbank goes there. */
    private class Column(val x: Float, val valley: Float) {
        val bankReach = getBankReach(x)
    }

    /** A tongue of snow: the middles of its round ends, and half its [width] at the lower one. */
    private class Tongue(val top: Vec2, val end: Vec2, val width: Float) {
        private val way = end - top
        private val square = lengthSquared(way)

        /** How far inside its border a place is. */
        fun getInside(x: Float, y: Float): Float {
            val share = clamp(((x - top.x) * way.x + (y - top.y) * way.y) / square, 0f, 1f)
            val asideX = x - (top.x + share * way.x)
            val asideY = y - (top.y + share * way.y)
            return width * mix(TONGUE_SPREAD, 1f, share) - sqrt(asideX * asideX + asideY * asideY)
        }
    }

    /** A place on the front of the faces: how high it is and how far to the viewer. */
    private class GroundPlace(val height: Float, val depth: Float)

    companion object {
        /** The ridge follows the balance across this half width. */
        const val RIDGE_REACH = 138f

        /** The mountain's foot, hidden in the snow. */
        const val FOOT_HEIGHT = -124f

        /**
         * The snowbank around the foot. The first swell is under the mountain, and the others come out of the valleys
         * between its spurs from the left to the right.
         */
        val BANK = GlassSnowbank(
            swells = listOf(
                GlassSnowbank.Swell(Vec2(0f, -8f), Vec2(170f, 90f), 11f),
                GlassSnowbank.Swell(Vec2(-128f, 34f), Vec2(57f, 60f), 15.5f),
                GlassSnowbank.Swell(Vec2(-50f, 76f), Vec2(60f, 48f), 17f),
                GlassSnowbank.Swell(Vec2(60f, 81f), Vec2(57f, 43f), 16.5f),
                GlassSnowbank.Swell(Vec2(140f, 40f), Vec2(54f, 60f), 15.5f)
            )
        )
        val BANK_PLACE = Vec3(0f, -119f, 38f)

        private val FACE_ROWS = listOf(
            FaceRow(1f, 0f, 0f),
            FaceRow(0.80f, 0.19f, 0.07f),
            FaceRow(0.55f, 0.45f, 0.14f),
            FaceRow(0.28f, 0.75f, 0.27f),
            FaceRow(0f, 1f, 0.50f)
        )
        private val FACE_COLUMNS =
            listOf(
                FaceColumn(0.24f, 0.32f),
                FaceColumn(0.54f, 1f),
                FaceColumn(0.76f, 0.6f),
                FaceColumn(1f, 0f)
            )

        /** Heights of the smoothed balance at even steps of the year, the highest one only at the summit. */
        private fun makeRidge(points: List<Vec2>): FloatArray {
            var span = 0
            val balances = FloatArray(SAMPLE_COUNT + 1) { index ->
                val share = index.toFloat() / SAMPLE_COUNT
                while (span < points.size - 2 && points[span + 1].x < share) span++
                val from = points[span]
                val to = points[span + 1]
                mix(from.y, to.y, smoothstep(from.x, to.x, share))
            }
            val summit = points.maxBy { it.y }.x
            val reach = (SMOOTHING * 3 * SAMPLE_COUNT).toInt()
            val weights =
                FloatArray(2 * reach + 1) {
                    getBell((it - reach).toFloat() / SAMPLE_COUNT, SMOOTHING)
                }
            val whole = weights.sum()
            val smoothed = FloatArray(SAMPLE_COUNT + 1) { index ->
                var sum = 0f
                for (number in weights.indices) {
                    sum +=
                        weights[number] *
                        balances[min(max(index + number - reach, 0), SAMPLE_COUNT)]
                }
                mix(sum / whole, 1f, getBell(index.toFloat() / SAMPLE_COUNT - summit, SUMMIT_WIDTH))
            }

            // Fills the dents between the summit and a plateau next to it that the balance itself does not have
            val middle = summit * SAMPLE_COUNT
            val left = middle.toInt()
            val right = ceil(middle).toInt()
            for (places in listOf(
                right..min(right + reach, SAMPLE_COUNT),
                left downTo max(left - reach, 0)
            )) {
                places.forEachIndexed { number, index ->
                    val lowest = places.take(number + 1).minOf { balances[it] }
                    val highest = places.drop(number).maxOf { smoothed[it] }
                    smoothed[index] = max(smoothed[index], min(lowest, highest))
                }
            }

            val fall = 1 - smoothed.min()
            val range = max(fall, SMALLEST_RANGE)
            val room = RIDGE_TOP - RIDGE_BOTTOM
            val top = RIDGE_TOP - (1 - fall / range) * SPARE_HEIGHT_SHARE * room
            return FloatArray(smoothed.size) { top - (1 - smoothed[it]) / range * room }
        }

        private fun getBell(distance: Float, width: Float) =
            exp(-distance * distance / (2 * width * width))

        private fun makeLine(ridge: FloatArray): List<Vec3> {
            val points = ridge.mapIndexed { index, height ->
                Vec3(getRidgePlace(index), height, 0f)
            }
            val lengths = FloatArray(points.size)
            for (index in 1..points.lastIndex) {
                lengths[index] = lengths[index - 1] + distance(points[index - 1], points[index])
            }
            var span = 0
            return List(LINE_POINT_COUNT) { index ->
                val place = lengths.last() * index / (LINE_POINT_COUNT - 1)
                while (span < points.size - 2 && lengths[span + 1] < place) span++
                val share = (place - lengths[span]) / (lengths[span + 1] - lengths[span])
                mix(points[span], points[span + 1], share)
            }
        }

        /** How far to the right a step of the ridge is. */
        private fun getRidgePlace(index: Int) =
            (index.toFloat() / SAMPLE_COUNT * 2 - 1) * RIDGE_REACH

        /** How far aside an end of the mountain spreads at its foot, under a [height] of the ridge. */
        private fun getEndReach(height: Float) =
            LEAST_END_REACH + END_REACH_RISE * (height - FOOT_HEIGHT)

        /** How far to the viewer the snowbank goes. */
        private fun getBankReach(x: Float): Float {
            var reach = LEAST_SPUR_REACH * 2
            while (reach > LEAST_SPUR_REACH) {
                if (BANK.getHeight(Vec2(x - BANK_PLACE.x, reach - BANK_PLACE.z)) != null) {
                    return reach
                }
                reach -= 2
            }
            return LEAST_SPUR_REACH
        }

        /** The larger of two distances inside a border, and more where they differ by less than [reach]. */
        private fun join(one: Float, other: Float, reach: Float): Float {
            val blend = max(0f, 1 - abs(one - other) / reach)
            return max(one, other) + reach / 4 * blend * blend
        }

        /** A number from -1 to 1 that is always the same for the same knot. */
        private fun getChance(column: Int, row: Int): Float {
            val value = sin(column * 12.9898f + row * 78.233f) * 437.585f
            return 2 * (value - floor(value)) - 1
        }
    }
}
