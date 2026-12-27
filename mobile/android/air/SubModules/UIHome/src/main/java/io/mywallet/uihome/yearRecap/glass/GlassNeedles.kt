package io.mywallet.uihome.yearRecap.glass

import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The flat needles of a Nordmann fir, combed to both sides of its twigs and over them. The twigs hang down [slope] in
 * rows, one over another like shingles, and fan out from the middle of each of the [boughs]. The slope takes how far up
 * it a place is, from 0 where it is the widest to 1, and its angle around the y axis. A twig is [twig] long and turned
 * from straight down by [lean], in radians. A needle is [needle] wide, thick and long, and the lowest ones hang
 * [overhang] below the slope. [snow] is how thick snow lies at a place: no needles stick out of it. None grow through a
 * point that [isTaken].
 *
 * A normal is longer than 1 and carries what the shader paints a needle with: see `needles.vert`.
 */
internal fun GlassMesh.Companion.needles(
    slope: (share: Float, angle: Float) -> Vec3,
    boughs: Int,
    twig: Float,
    needle: Vec3,
    overhang: (angle: Float) -> Float,
    lean: (angle: Float) -> Float,
    snow: (share: Float, angle: Float) -> Float = { _, _ -> 0f },
    isTaken: (Vec3) -> Boolean
): GlassMesh {
    val bed = NeedleBed(slope, needle, snow, isTaken)
    bed.grow(boughs, twig, overhang, lean)
    return bed.makeMesh()
}

/**
 * The needles over one slope. They are all laid first, as how dark each place is depends on those over it. There are so
 * many that their points are worked out number by number, without vectors.
 */
private class NeedleBed(
    private val slope: (share: Float, angle: Float) -> Vec3,
    private val needle: Vec3,
    snowThickness: (share: Float, angle: Float) -> Float,
    private val isTaken: (Vec3) -> Boolean
) {
    /** How long the slope is. */
    private val whole: Float

    /** How far up the slope, from 0 to 1, evenly spread distances along it are. */
    private val shares: FloatArray

    /** How thick the snow is. */
    private val snow: SlopeMap
    private val needles = ArrayList<Needle>()
    private var seed = 7

    init {
        val lengths = FloatArray(LENGTH_STEPS + 1)
        var last = slope(0f, 0f)
        for (step in 1..LENGTH_STEPS) {
            val next = slope(step.toFloat() / LENGTH_STEPS, 0f)
            lengths[step] = lengths[step - 1] + distance(last, next)
            last = next
        }
        whole = lengths[LENGTH_STEPS]
        var high = 1
        shares = FloatArray(SHARE_STEPS + 1) { step ->
            val distance = whole * step / SHARE_STEPS
            while (high < LENGTH_STEPS && lengths[high] < distance) high++
            (high - 1 + (distance - lengths[high - 1]) / (lengths[high] - lengths[high - 1])) /
                LENGTH_STEPS
        }
        snow = SlopeMap(CELL * needle.x, 0f)
        snow.fill(snowThickness)
    }

    /** The next of a row of numbers from -1 to 1 that is always the same. */
    private fun getRandom(): Float {
        seed = seed * 1_664_525 + 1_013_904_223
        return (seed ushr 8).toFloat() / (1 shl 23) - 1
    }

    /** How far up the slope, from 0 to 1, a [distance] along it is. */
    private fun getShare(distance: Float): Float {
        val place = distance / whole * SHARE_STEPS
        if (place <= 0) return 0f
        if (place >= SHARE_STEPS) return 1f
        val low = place.toInt()
        return mix(shares[low], shares[low + 1], place - low)
    }

    /** The place at a [distance] up the slope, or below its foot if it is negative, where things hang straight down. */
    private fun getPlace(distance: Float, angle: Float): Place {
        val share = getShare(distance)
        val low = slope(max(0f, share - 0.04f), angle)
        val high = slope(min(1f, share + 0.04f), angle)
        val level = max(share, 0.001f)
        val side = normalize(slope(level, angle + 0.03f) - slope(level, angle - 0.03f))
        val hanging = smoothstep(0.5f * needle.z, -0.5f * needle.z, distance)
        val straight = Vec3(0.55f * sin(angle), -1f, 0.55f * cos(angle))
        val down = normalize(mix(normalize(low - high), straight, hanging))
        return Place(
            slope(share, angle) + down * max(0f, -distance),
            down,
            side,
            normalize(cross(down, side))
        )
    }

    fun grow(boughs: Int, twig: Float, overhang: (Float) -> Float, lean: (Float) -> Float) {
        val tips = 0.8f * needle.z
        val step = 0.45f * twig

        // How many twigs `spread` apart lie around the slope at a distance up it
        fun getCount(distance: Float, spread: Float): Int {
            val middle = slope(getShare(distance), 0f)
            val around = FULL_TURN * length(Vec2(middle.x, middle.z)) / (spread * needle.z)
            return if (around > 0.8f * boughs) {
                boughs * max(1, (around / boughs).roundToInt())
            } else {
                max(6, around.roundToInt())
            }
        }

        fun getAngle(number: Int, count: Int, shift: Float) =
            (number + shift + 0.05f * getRandom()) / count * FULL_TURN

        // The hem, each layer of it a little shorter than the one over it
        val hemCount = getCount(0f, 1f)
        for (layer in 0 until 3) {
            for (number in 0 until hemCount) {
                val angle = getAngle(number, hemCount, if (layer == 1) 0.5f else 0f)
                val end = 0.04f * twig * getRandom() - overhang(angle) + 0.35f * needle.z * layer
                // From just under the snow, or from as far up as it is long
                val start = min(findSnowFoot(angle) + 0.35f * needle.z, end + tips + twig)
                addTwig(
                    start = start,
                    angle = angle,
                    turn = lean(angle) + 0.04f * getRandom(),
                    length = max(start - end - tips, 0.3f * twig),
                    lift = (if (number % 2 == 0) 0.25f else 0.7f) - 0.6f * layer,
                    layer = if (layer < 2) Layer.HEM else Layer.DEEP
                )
            }
        }

        // The rows up the slope, of which the last one covers the very top
        val first = tips + twig + step
        val last = whole + 0.2f * twig + overhang(0f)
        val rows = max(1, ((last - first) / step).roundToInt())
        for (row in 0..rows) {
            val distance = mix(first, last, row.toFloat() / rows)
            // As many as fit around where they are the widest, which is nearer to their ends at the top
            val widest = distance - overhang(0f) - mix(0.6f, 0.95f, distance / whole) * twig
            val count = getCount(widest, 1.3f)
            for (number in 0 until count) {
                val angle = getAngle(number, count, if (row % 2 == 0) 0.5f else 0f)
                val start = min(distance - overhang(angle) + 0.03f * twig * getRandom(), whole)
                // Every other one lies higher, so that neighbors do not grow through each other
                addTwig(
                    start = start,
                    angle = angle,
                    turn = lean(angle) + 0.04f * getRandom(),
                    length = twig,
                    lift = if (number % 2 == 0) 0.25f else 0.75f,
                    layer = Layer.SLOPE
                )
                if (row % 2 == 0) {
                    val deepAngle = angle + PI_F / count
                    addTwig(
                        start,
                        deepAngle,
                        turn = lean(deepAngle),
                        length = twig,
                        lift = 0f,
                        layer = Layer.DEEP
                    )
                }
            }
        }
    }

    /** How far up the slope the snow begins at an [angle], endlessly far where there is none. */
    private fun findSnowFoot(angle: Float): Float {
        var step = 0
        while (true) {
            val distance = step * (0.1f * needle.z)
            if (distance >= 0.6f * whole) return Float.POSITIVE_INFINITY
            if (snow.getHeight(distance, angle) > 0) return distance
            step++
        }
    }

    /** A twig that lies on the slope and rises from it toward its end, over the roots of the next ones. */
    private fun addTwig(
        start: Float,
        angle: Float,
        turn: Float,
        length: Float,
        lift: Float,
        layer: Layer
    ) {
        val isDeep = layer == Layer.DEEP
        val tone = getRandom()
        val pitch = (if (isDeep) 1.9f else 1.45f) * needle.x
        val stations = max(2, (length / pitch).roundToInt())
        val cosine = cos(turn)
        val sine = sin(turn)
        var distance = start
        var turned = angle
        for (number in 0..stations) {
            val along = number.toFloat() / stations
            val place = getPlace(distance, turned)
            val station = Station(
                place = place,
                way = place.down * cosine + place.side * sine,
                across = place.side * cosine - place.down * sine,
                distance = distance,
                height = needle.x * if (isDeep) 0.1f + lift else 0.2f + lift + along,
                tone = tone,
                youth = if (layer == Layer.HEM) {
                    0.35f + 0.35f * along
                } else {
                    smoothstep(0.45f, 1f, along)
                },
                layer = layer
            )
            val size = mix(1f, 0.86f, along)
            if (number == stations) {
                addNeedle(station, around = -1.45f, spread = 0.30f, size = size * 0.88f)
                addNeedle(station, around = 1.45f, spread = 0.30f, size = size * 0.88f)
                addNeedle(station, around = 0f, spread = 0f, size = size * 1.04f)
            } else {
                val spread = if (layer == Layer.SLOPE) SPREAD else HEM_SPREAD
                addNeedle(station, around = -1.45f, spread = spread, size = size)
                addNeedle(station, around = 1.45f, spread = spread, size = size)
                // The row over the twig
                if (!isDeep) addNeedle(station, around = 0f, spread = 0.22f, size = 0.75f * size)
            }
            val radius = sqrt(place.point.x * place.point.x + place.point.z * place.point.z)
            distance -= length / stations * cosine
            turned += length / stations * sine / max(radius, needle.z)
        }
    }

    /** [around] the twig is 0 out of the slope and a right angle to its sides. */
    private fun addNeedle(station: Station, around: Float, spread: Float, size: Float) {
        val place = station.place
        val out = place.out
        val across = station.across
        val turn = around + 0.06f * getRandom()
        val angle = spread + 0.05f * getRandom()

        // The needle leaves the twig at the angle, to the side where `turn` looks
        val ahead = cos(angle)
        val upward = sin(angle) * cos(turn)
        val aside = sin(angle) * sin(turn)
        val wayX = station.way.x * ahead + out.x * upward + across.x * aside
        val wayY = station.way.y * ahead + out.y * upward + across.y * aside
        val wayZ = station.way.z * ahead + out.z * upward + across.z * aside

        // It is twisted at its root, so that its face looks to the sky
        val twist = 0.22f * sin(turn) + 0.05f * getRandom()
        val lookX = out.x + across.x * twist
        val lookY = out.y + 0.35f + across.y * twist
        val lookZ = out.z + across.z * twist
        val share = lookX * wayX + lookY * wayY + lookZ * wayZ
        val faceX = lookX - wayX * share
        val faceY = lookY - wayY * share
        val faceZ = lookZ - wayZ * share
        val length = sqrt(faceX * faceX + faceY * faceY + faceZ * faceZ)

        val leaf = Needle(
            rootX = place.point.x + out.x * station.height,
            rootY = place.point.y + out.y * station.height,
            rootZ = place.point.z + out.z * station.height,
            wayX = wayX,
            wayY = wayY,
            wayZ = wayZ,
            faceX = faceX / length,
            faceY = faceY / length,
            faceZ = faceZ / length,
            length = needle.z * size * (1 + 0.07f * getRandom()),
            width = needle.x * (1 + 0.05f * getRandom()),
            bend = needle.z * (0.07f + 0.03f * getRandom()),
            tone = 0.5f + 0.3f * station.tone + 0.2f * getRandom(),
            youth = station.youth,
            isDeep = station.layer == Layer.DEEP,
            distance = station.distance,
            height = station.height,
            descent = wayX * place.down.x + wayY * place.down.y + wayZ * place.down.z,
            rise = wayX * out.x + wayY * out.y + wayZ * out.z
        )
        if (!isBlocked(leaf) && !isInSnow(leaf, isFromUnder = station.layer == Layer.HEM)) {
            needles.add(leaf)
        }
    }

    private fun isBlocked(leaf: Needle): Boolean {
        for (step in 1..TAKEN_STEPS) {
            val along = step.toFloat() / TAKEN_STEPS
            if (isTaken(Vec3(leaf.getX(along), leaf.getY(along), leaf.getZ(along)))) return true
        }
        return false
    }

    /**
     * Whether snow hides the needle or the needle lies on it. It may go under the snow's edge or, at its foot, come out
     * from there.
     */
    private fun isInSnow(leaf: Needle, isFromUnder: Boolean): Boolean {
        val acrossX = leaf.acrossX * leaf.width / 2
        val acrossZ = leaf.acrossZ * leaf.width / 2
        // How many places along it are under the snow and in or over it, and the first and the last of both
        var hidden = 0
        var over = 0
        var first = SNOW_STEPS
        var last = 0
        for (step in 0..SNOW_STEPS) {
            val along = step.toFloat() / SNOW_STEPS
            val distance = leaf.getDistance(along)
            var least = 0f
            var most = 0f
            if (snow.isAny(distance)) {
                val x = leaf.getX(along)
                val z = leaf.getZ(along)
                val left = snow.getHeight(distance, atan2(x - acrossX, z - acrossZ))
                val middle = snow.getHeight(distance, atan2(x, z))
                val right = snow.getHeight(distance, atan2(x + acrossX, z + acrossZ))
                least = min(left, min(middle, right))
                most = max(left, max(middle, right))
            }
            // Under the slope it is hidden too
            if (least > leaf.getHeight(along) + needle.y / 2) {
                hidden++
            } else if (most > 0) {
                over++
            } else {
                continue
            }
            first = min(first, step)
            last = step
        }
        val covered = hidden + over
        if (covered == 0) return false
        // What is seen of it has to be in one piece, and long enough not to look like a stub
        if (isFromUnder) return covered > 5 || last >= covered || over > (if (hidden == 0) 2 else 1)
        return if (hidden == 0) {
            over > 1
        } else {
            covered > 7 || first <= SNOW_STEPS - covered || over > 2
        }
    }

    /** Writes the needles down sector by sector. */
    fun makeMesh(): GlassMesh {
        val cover = makeCover()
        val sectors = List(SECTOR_COUNT) { ArrayList<Needle>() }
        for (leaf in needles) {
            val turn = atan2(leaf.getX(0.5f), leaf.getZ(0.5f)) / FULL_TURN + 0.5f
            sectors[min((turn * SECTOR_COUNT).toInt(), SECTOR_COUNT - 1)].add(leaf)
        }
        val builder = GlassMeshBuilder(needles.sumOf { it.outline.size * it.section.size + 1 })
        val ends = IntArray(SECTOR_COUNT)
        for (sector in 0 until SECTOR_COUNT) {
            for (leaf in sectors[sector]) addNeedleTo(builder, leaf, cover)
            ends[sector] = builder.indexCount
        }
        return builder.build(ends)
    }

    /** Writes a needle down as vertices, each with how open its place is. */
    private fun addNeedleTo(builder: GlassMeshBuilder, leaf: Needle, cover: SlopeMap) {
        val section = leaf.section
        val start = builder.vertexCount
        val sides = section.size
        val rings = leaf.outline.size
        val paint = 2 * (3.99f * leaf.tone).toInt() + 8 * (3.99f * leaf.youth).toInt()
        for (ring in leaf.outline) {
            val along = ring.x
            val x = leaf.getX(along)
            val y = leaf.getY(along)
            val z = leaf.getZ(along)
            // On its left edge, its middle and its right edge
            val breadth = ring.y * leaf.width / 2
            val edgeX = leaf.acrossX * breadth
            val edgeZ = leaf.acrossZ * breadth
            val top = leaf.getHeight(along) + needle.y / 4
            val left = getOpenness(leaf, cover, x - edgeX, z - edgeZ, along, top)
            val middle = getOpenness(leaf, cover, x, z, along, top)
            val right = getOpenness(leaf, cover, x + edgeX, z + edgeZ, along, top)
            for (spot in section) {
                val aside = spot.side * breadth
                val lift = spot.up * needle.y / 2 * (0.4f + 0.6f * ring.y)
                val open = if (spot.side == 0f) {
                    middle
                } else if (spot.side < 0) {
                    left
                } else {
                    right
                }
                addVertex(
                    builder = builder,
                    x = x + leaf.acrossX * aside + leaf.faceX * lift,
                    y = y + leaf.acrossY * aside + leaf.faceY * lift,
                    z = z + leaf.acrossZ * aside + leaf.faceZ * lift,
                    normalX = leaf.acrossX * spot.normal.x + leaf.faceX * spot.normal.y,
                    normalY = leaf.acrossY * spot.normal.x + leaf.faceY * spot.normal.y,
                    normalZ = leaf.acrossZ * spot.normal.x + leaf.faceZ * spot.normal.y,
                    paint = if (spot.isGroove) paint + 1 else paint,
                    open = open
                )
            }
        }
        val x = leaf.getX(1f)
        val z = leaf.getZ(1f)
        val tip = addVertex(
            builder = builder,
            x = x,
            y = leaf.getY(1f),
            z = z,
            normalX = leaf.wayX + 0.5f * leaf.faceX,
            normalY = leaf.wayY + 0.5f * leaf.faceY,
            normalZ = leaf.wayZ + 0.5f * leaf.faceZ,
            paint = paint,
            open = getOpenness(leaf, cover, x, z, 1f, leaf.getHeight(1f))
        )
        for (side in 0 until sides - 1) {
            for (ring in 0 until rings - 1) {
                val b = start + ring * sides + side
                val a = b + 1
                val c = a + sides
                val d = b + sides
                builder.addTriangle(a, b, c)
                builder.addTriangle(b, d, c)
            }
            val last = start + (rings - 1) * sides + side
            builder.addTriangle(last + 1, last, tip)
        }
    }

    /**
     * Adds a vertex and returns its number. The whole part of its normal's length is [paint] and 1, and the rest is how
     * [open] the place is.
     */
    private fun addVertex(
        builder: GlassMeshBuilder,
        x: Float,
        y: Float,
        z: Float,
        normalX: Float,
        normalY: Float,
        normalZ: Float,
        paint: Int,
        open: Float
    ): Int {
        val length = sqrt(normalX * normalX + normalY * normalY + normalZ * normalZ)
        val scale = (paint + 1.05f + 0.9f * open) / length
        return builder.addVertex(x, y, z, normalX * scale, normalY * scale, normalZ * scale)
    }

    /** How high the needles stand over each cell of the slope. */
    private fun makeCover(): SlopeMap {
        val cover = SlopeMap(CELL * needle.x, 4 * needle.z)
        for (leaf in needles) {
            val acrossX = leaf.acrossX * leaf.width * 0.36f
            val acrossZ = leaf.acrossZ * leaf.width * 0.36f
            val steps = (leaf.length / cover.cell).toInt() + 1
            for (step in 0..steps) {
                val along = step.toFloat() / steps
                val x = leaf.getX(along)
                val z = leaf.getZ(along)
                val distance = leaf.getDistance(along)
                val height = leaf.getHeight(along) + needle.y / 2
                cover.raise(distance, atan2(x - acrossX, z - acrossZ), height)
                cover.raise(distance, atan2(x, z), height)
                cover.raise(distance, atan2(x + acrossX, z + acrossZ), height)
            }
        }
        return cover
    }

    /** How open the place of a needle at [x] and [z] is, which is [height] over the slope. */
    private fun getOpenness(
        leaf: Needle,
        cover: SlopeMap,
        x: Float,
        z: Float,
        along: Float,
        height: Float
    ): Float {
        val share = if (leaf.isDeep) 0.6f else mix(0.62f, 1f, along)
        return share * getOpenness(cover, leaf.getDistance(along), atan2(x, z), height)
    }

    /** From 0 deep between the needles to 1 where nothing around stands higher. */
    private fun getOpenness(cover: SlopeMap, distance: Float, angle: Float, height: Float): Float {
        val ways = AROUND
        var shade = 0f
        for (index in ways.indices step 3) {
            val over =
                cover.getHeight(distance + ways[index] * cover.cell, angle, ways[index + 1]) -
                    height
            shade += min(max(over / (ways[index + 2] * cover.cell) - 0.12f, 0f), 1f)
        }
        return max(0f, 1 - shade / 7)
    }

    /**
     * Heights over the slope, in rows of cells around it. The rows are [cell] apart, and the lowest one is [below]
     * under the slope's foot.
     */
    private inner class SlopeMap(val cell: Float, below: Float) {
        /** The number of the lowest row. */
        private val low = -(below / cell).toInt()

        /** Of each row: the number of its first cell, how many cells it has, and the highest of their heights. */
        private val starts = IntArray((whole / cell).toInt() - low + 1)
        private val counts = IntArray(starts.size)
        private val highest = FloatArray(starts.size)
        private val heights: FloatArray

        init {
            var start = 0
            for (row in starts.indices) {
                val point = slope(getRowShare(row), 0f)
                starts[row] = start
                counts[row] = max(6, (FULL_TURN * length(Vec2(point.x, point.z)) / cell).toInt())
                start += counts[row]
            }
            heights = FloatArray(start)
        }

        private fun getRowShare(row: Int) = getShare((low + row) * cell)

        /** [thickness] takes how far up the slope a place is, from 0 to 1, and its angle. */
        fun fill(thickness: (share: Float, angle: Float) -> Float) {
            for (row in starts.indices) {
                val share = getRowShare(row)
                for (column in 0 until counts[row]) {
                    val height = thickness(share, (column + 0.5f) / counts[row] * FULL_TURN)
                    heights[starts[row] + column] = height
                    highest[row] = max(highest[row], height)
                }
            }
        }

        private fun getRow(distance: Float) = min(
            max((distance / cell).roundToInt() - low, 0),
            starts.size - 1
        )

        private fun getIndex(row: Int, angle: Float, aside: Float): Int {
            val count = counts[row]
            val column = floor(angle / FULL_TURN * count + aside).toInt() % count
            return starts[row] + if (column < 0) column + count else column
        }

        fun raise(distance: Float, angle: Float, height: Float) {
            val index = getIndex(getRow(distance), angle, 0f)
            heights[index] = max(heights[index], height)
        }

        /** [aside] is how many cells to the right of the angle. */
        fun getHeight(distance: Float, angle: Float, aside: Float = 0f) =
            heights[getIndex(getRow(distance), angle, aside)]

        /** Whether anything is over the slope at this [distance] up it. */
        fun isAny(distance: Float) = highest[getRow(distance)] > 0
    }

    /** A place on the slope or hanging below it: the way [down] it, to the right of that and [out] of it. */
    private class Place(val point: Vec3, val down: Vec3, val side: Vec3, val out: Vec3)

    /**
     * Which part of the tree a twig is in. Those of the hem come out from under the snow, the ones over it go under it,
     * and the deep ones are dark and close the gaps between the others.
     */
    private enum class Layer { HEM, SLOPE, DEEP }

    /** Where needles grow from a twig: its [way] there, the way [across] it, and what they have in common. */
    private class Station(
        val place: Place,
        val way: Vec3,
        val across: Vec3,
        val distance: Float,
        val height: Float,
        val tone: Float,
        val youth: Float,
        val layer: Layer
    )

    /**
     * Its flat face looks along [faceX], [faceY] and [faceZ], and its tip hangs [bend] down from the way. [tone] and
     * [youth] are from 0 to 1: how light it is among the others, and how young. One that [isDeep] is in the layer under
     * the others, which closes the gaps between them. [distance] and [height] are of its root: how far up the slope and
     * over it, and [descent] and [rise] are what each goes by along the needle.
     */
    private class Needle(
        val rootX: Float,
        val rootY: Float,
        val rootZ: Float,
        val wayX: Float,
        val wayY: Float,
        val wayZ: Float,
        val faceX: Float,
        val faceY: Float,
        val faceZ: Float,
        val length: Float,
        val width: Float,
        val bend: Float,
        val tone: Float,
        val youth: Float,
        val isDeep: Boolean,
        val distance: Float,
        val height: Float,
        val descent: Float,
        val rise: Float
    ) {
        val acrossX = wayY * faceZ - wayZ * faceY
        val acrossY = wayZ * faceX - wayX * faceZ
        val acrossZ = wayX * faceY - wayY * faceX
        val outline get() = if (isDeep) DEEP_OUTLINE else OUTLINE
        val section get() = if (isDeep) DEEP_SECTION else SECTION

        /** The middle of the needle [along] it, from 0 at its root to 1. */
        fun getX(along: Float) = rootX + wayX * length * along - faceX * bend * along * along
        fun getY(along: Float) = rootY + wayY * length * along - faceY * bend * along * along
        fun getZ(along: Float) = rootZ + wayZ * length * along - faceZ * bend * along * along

        fun getDistance(along: Float) = distance - descent * length * along
        fun getHeight(along: Float) = height + rise * length * along - bend * along * along
    }

    /**
     * A point of a needle's section: how far to the side, how far up, the normal there and whether it is the bottom of
     * the groove.
     */
    private class Spot(
        val side: Float,
        val up: Float,
        val normal: Vec2,
        val isGroove: Boolean = false
    )

    private companion object {
        /** Half of a needle's outline from its root to its tip: how far along it and how wide it is, from 0 to 1. */
        val OUTLINE = arrayOf(Vec2(0f, 0.6f), Vec2(0.3f, 1f), Vec2(0.88f, 0.86f))
        val DEEP_OUTLINE = arrayOf(Vec2(0f, 0.8f), Vec2(0.8f, 0.9f))

        /** A needle's section over its open underside, which is not seen. */
        val SECTION = arrayOf(
            Spot(1f, 0f, Vec2(0.95f, 0.30f)),
            Spot(0.66f, 0.95f, Vec2(0.30f, 0.95f)),
            Spot(0f, 0.62f, Vec2(0f, 1f), isGroove = true),
            Spot(-0.66f, 0.95f, Vec2(-0.30f, 0.95f)),
            Spot(-1f, 0f, Vec2(-0.95f, 0.30f))
        )

        /** Those deep under the others are plain. */
        val DEEP_SECTION = arrayOf(
            Spot(1f, 0f, Vec2(0.7f, 0.7f)),
            Spot(0f, 0.8f, Vec2(0f, 1f)),
            Spot(-1f, 0f, Vec2(-0.7f, 0.7f))
        )

        /** How far the needles turn from their twig, in radians. Those of the hem hang closer to it. */
        const val SPREAD = 0.66f
        const val HEM_SPREAD = 0.50f

        /** How many parts around the slope can be left out on its far side. */
        const val SECTOR_COUNT = 24

        /** The cells of the maps of the slope, in widths of a needle. */
        const val CELL = 0.4f

        /** How many pieces the slope is measured in, and how many shares of it are kept. */
        const val LENGTH_STEPS = 40
        const val SHARE_STEPS = 160

        /** At how many places along a needle it is checked against what is in its way and against the snow. */
        const val TAKEN_STEPS = 5
        const val SNOW_STEPS = 10

        const val FULL_TURN = 2 * PI_F

        /**
         * The ways to the places around one that can shade it, in cells, one after another: up the slope, to the side
         * and how far.
         */
        val AROUND = (0 until 8).flatMap { index ->
            val near = index * PI_F / 4
            val far = near + 0.4f
            listOf(2.5f * cos(near), 2.5f * sin(near), 2.5f, 6 * cos(far), 6 * sin(far), 6f)
        }.toFloatArray()
    }
}
