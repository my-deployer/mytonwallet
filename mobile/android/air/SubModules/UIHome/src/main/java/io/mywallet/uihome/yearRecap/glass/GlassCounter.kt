package io.mywallet.uihome.yearRecap.glass

import android.graphics.Bitmap
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * A page's large number under a small title of its own. Both are there as the page opens, and the number counts up from 0.
 * Its digits are of equal widths while they change, so they keep their places, and take their own as the count stops.
 *
 * [format] makes the texts of [value] and of the numbers before it. One that [isAmount] has a smaller and paler fraction
 * and currency. [unit] is a mark before the number, as pale as a currency and [unitHeight] heights of the number's capitals
 * tall.
 */
internal class GlassCounter(
    private val typesetter: GlassTypesetter,
    title: String,
    private val value: Double,
    private val isAmount: Boolean,
    unit: Bitmap? = null,
    unitHeight: Float = 1f,
    private val format: (Double) -> String
) {
    private val title = typesetter.setLabel(title)
    private val size: Float
    private val last: GlassText
    private val unit: GlassText?

    /** What the unit takes of the line with the gap after it. */
    private val unitRoom: Float
    val taps = makeTicks { format(value * it) }

    init {
        val room = if (unit == null) 0f else unitHeight * unit.width / unit.height + UNIT_GAP
        // It is the widest while it counts
        val full = setText(value, GlassTypesetter.NUMBER_SIZE, evenness = 1f)
        size =
            GlassTypesetter.NUMBER_SIZE * min(1f, NUMBER_WIDTH / (full.width + room * full.height))
        last = setText(value, size)
        this.unit = unit?.let { typesetter.setMark(it, unitHeight * last.height) }
        unitRoom = room * last.height
    }

    /** Stands on the board's line for the number, in the middle together with the unit. */
    fun addTo(frame: GlassFrame, moment: GlassMoment, board: GlassBoard) {
        val text = setText(value * getProgress(moment.time), size, getEvenness(moment.time))
        val pose = getLargeTextPose(last.height, board.numberLine, moment, board.numberScale)
        // Grows away from the unit, and to both sides without one
        val width = last.width + unitRoom
        val place = if (unit == null) 0f else unitRoom - (width - text.width) / 2
        frame.add(GlassFigures(text, pose.placing(GlassPose(Vec3(place, 0f, 0f)))))
        if (unit != null) {
            val unitPose = pose.placing(GlassPose(Vec3((unit.width - width) / 2, 0f, 0f)))
            frame.add(GlassFigures(unit, unitPose, opacity = GlassTypesetter.SECONDARY_OPACITY))
        }
        val titlePose = pose.placing(GlassPose(Vec3(0f, last.height / 2 + board.labelGap, 0f)))
        frame.add(GlassFigures(title, titlePose, opacity = GlassTypesetter.LABEL_OPACITY))
    }

    private fun setText(value: Double, size: Float, evenness: Float = 0f) = format(value).let {
        if (isAmount) {
            typesetter.setAmount(it, size, evenness)
        } else {
            typesetter.setNumber(it, size, evenness = evenness)
        }
    }

    companion object {
        private const val DURATION = 1.7

        /** Its digits start to take their own widths this share of the count in, as they change slowly by then. */
        private const val EVEN_SHARE = 0.55f

        /** The width that a page's number can take on the board. */
        private const val NUMBER_WIDTH = 350f

        /** How far the mark of its unit is from a number, in heights of the number's capitals. */
        private const val UNIT_GAP = 0.28f

        /**
         * The ticks of a number that counts up: how weak they are and the least time between two, at the start of the count
         * and at its end.
         */
        private const val TICK_STRENGTH = 0.55f
        private const val FIRST_TICK_GAP = 0.06
        private const val LAST_TICK_GAP = 0.13
        private const val TICK_FRAMES_PER_SECOND = 60

        /** How much of its value a number shows by [time]. */
        fun getProgress(time: Double) = 1 - (1 - min(1.0, max(0.0, time / DURATION))).pow(3)

        /** How equal the widths of a number's digits are by [time]. */
        fun getEvenness(time: Double) = 1 - smoothstep(EVEN_SHARE, 1f, (time / DURATION).toFloat())

        /**
         * Ticks for a count that shows [format] of its progress. Each comes with a new text, the last one with the last text,
         * and they slow down with the count.
         */
        fun makeTicks(format: (Double) -> String): List<GlassTap> {
            fun getGap(time: Double) = mix(FIRST_TICK_GAP, LAST_TICK_GAP, time / DURATION)

            val times = ArrayList<Double>()
            var shown = format(0.0)
            var change = 0.0
            for (frame in 1..(DURATION * TICK_FRAMES_PER_SECOND).toInt()) {
                val time = frame.toDouble() / TICK_FRAMES_PER_SECOND
                val next = format(getProgress(time))
                if (next == shown) continue
                shown = next
                change = time
                if (time - (times.lastOrNull() ?: -1.0) >= getGap(time)) times += time
            }
            val last = times.lastOrNull()
            if (last != null && last < change) {
                if (change - last < getGap(change)) times.removeAt(times.lastIndex)
                times += change
            }
            return times.map { GlassTap(it, GlassTap.Feel.TICK, TICK_STRENGTH) }
        }
    }
}

/** From one line of a large text to the next, in heights of its capitals. */
private const val LINE_STEP = 1.6f

/**
 * The middle of a page's large text of [height], which stands on [line]. It is there as the page opens and grows a little.
 */
internal fun getLargeTextPose(height: Float, line: Float, moment: GlassMoment, scale: Float = 1f) =
    GlassPose(
        Vec3(0f, line + scale * height / 2, 0f),
        scale =
            scale * mix(0.8f, 1f, moment.spring(0.0))
    )

/** Adds a page's large text, the last of its [lines] standing on [line]. */
internal fun GlassFrame.addLargeText(
    lines: List<GlassText>,
    line: Float,
    moment: GlassMoment,
    scale: Float = 1f
) {
    val height = lines.lastOrNull()?.height ?: return
    val pose = getLargeTextPose(height, line, moment, scale)
    lines.forEachIndexed { index, text ->
        val lift = (lines.lastIndex - index) * LINE_STEP * height
        add(GlassFigures(text, pose.placing(GlassPose(Vec3(0f, lift, 0f)))))
    }
}

/** From the line that a page's large text stands on to the tops of its first line's capitals. */
internal fun getLargeTextHeight(lines: List<GlassText>) =
    lines.lastOrNull()?.let { it.height * (1 + LINE_STEP * (lines.size - 1)) } ?: 0f
