package io.mywallet.uihome.yearRecap.artwork

import android.graphics.Bitmap
import android.graphics.Color
import io.mywallet.uihome.yearRecap.glass.EYE_DISTANCE
import io.mywallet.uihome.yearRecap.glass.GlassBody
import io.mywallet.uihome.yearRecap.glass.GlassFigures
import io.mywallet.uihome.yearRecap.glass.GlassFrame
import io.mywallet.uihome.yearRecap.glass.GlassLine
import io.mywallet.uihome.yearRecap.glass.GlassMesh
import io.mywallet.uihome.yearRecap.glass.GlassMoment
import io.mywallet.uihome.yearRecap.glass.GlassPose
import io.mywallet.uihome.yearRecap.glass.GlassSurface
import io.mywallet.uihome.yearRecap.glass.GlassText
import io.mywallet.uihome.yearRecap.glass.GlassTint
import io.mywallet.uihome.yearRecap.glass.GlassTypesetter
import io.mywallet.uihome.yearRecap.glass.Vec3
import io.mywallet.uihome.yearRecap.glass.pane
import io.mywallet.uihome.yearRecap.glass.squircle
import kotlin.math.max
import kotlin.math.min

private const val PANEL_WIDTH = 352f
private const val PANEL_DEPTH = 56f

/**
 * The panel is laid out as a section of the app's lists, on glass that the sky shows through. Its corners are those of
 * Home's banners.
 */
private const val PANEL_CORNER = 26f
private const val PANEL_RIM = 20f

/** Over the first row and under the last one. */
private const val PANEL_INSET = 7f
private val PANEL_COLOR = Vec3(0.15f, 0.36f, 0.98f)
private val PANEL_TINT = GlassTint(PANEL_COLOR, PANEL_COLOR, PANEL_COLOR)
private const val PANEL_OPACITY = 0.6f
private const val PANEL_RISE = 330f
private const val PANEL_RISE_DURATION = 0.7

/**
 * The heading over the panel is that of a section of the app's lists: its size, how far from the panel's side it
 * starts, how high over the panel it stands, and how opaque it is.
 */
private const val HEADING_SIZE = 17f
private const val HEADING_INSET = 17f
private const val HEADING_GAP = 12f
private const val HEADING_OPACITY = 0.75f

private const val ROW_HEIGHT = 52f

/** The most the rows take together, where they stand closer to each other. */
private const val ROWS_HEIGHT = 264f
private const val ROW_INSET = 16f

/** From the middle of the panel to where the rows start and end. */
private const val ROW_EDGE = PANEL_WIDTH / 2 - ROW_INSET

/** How far in front of the middle of the panel the rows are, a little over its face. */
private const val ROW_DEPTH = PANEL_DEPTH / 2 + 0.5f

/** The rows' icons lie on tiles in the shape and the colors of the icons in the app's settings. */
private const val BADGE_SIZE = 28f

/** In halves of the tile's side. */
private const val BADGE_DEPTH = 0.08f
private const val MARK_SIZE = 16.5f
private const val MARK_GAP = 12f
private const val TEXT_SIZE = 16f

/** How far the mark of a value's unit is from the value. */
private const val UNIT_GAP = 5f
private const val UNIT_OPACITY = 0.8f

/** The least between the title and the value. */
private const val TEXT_GAP = 14f

/** How far toward its end a row starts, still over the panel. */
private const val ROW_SHIFT = 12f
private const val ROWS_START = 0.28
private const val ROW_DELAY = 0.1

/** What the wallet did in up to six [rows] on a panel, with a [heading] over it. */
internal class YearRecapFinaleSummary(
    typesetter: GlassTypesetter,
    heading: String,
    rows: List<Row>,
    isRtl: Boolean
) {
    class Row(
        val mark: Bitmap?,
        /** The color of the tile under the mark. */
        val badge: Badge,
        val title: String,
        val value: String,
        /** A flat mark of the value's unit, before the value. */
        val unit: Bitmap? = null,
        /** How tall that mark is. */
        val unitHeight: Float = 11f
    )

    enum class Badge(top: Vec3, bottom: Vec3) {
        ORANGE(Vec3(1f, 0.663f, 0.302f), Vec3(1f, 0.525f, 0.008f)),
        RED(Vec3(1f, 0.345f, 0.384f), Vec3(1f, 0.008f, 0.188f)),
        GREEN(Vec3(0.184f, 0.875f, 0.463f), Vec3(0.004f, 0.796f, 0.282f)),
        PURPLE(Vec3(0.675f, 0.486f, 1f), Vec3(0.576f, 0.333f, 0.996f)),
        YELLOW(Vec3(1f, 0.86f, 0.22f), Vec3(1f, 0.70f, 0f)),
        BLUE(Vec3(0.004f, 0.671f, 1f), Vec3(0.004f, 0.549f, 1f));

        val tint = GlassTint(light = top, dark = bottom, edge = bottom * 0.8f)
    }

    private class Line(
        val mark: GlassText?,
        val tint: GlassTint,
        val title: GlassText,
        val value: GlassText,
        val unit: GlassText?,
        /** The middles of the texts on the panel and their scales. */
        val titlePose: GlassPose,
        val valuePose: GlassPose,
        val unitPose: GlassPose,
        /** Where the title begins, and the row's middle. */
        val start: Float,
        val y: Float
    )

    /** The texts of a row before they have their places. */
    private class Part(
        val mark: GlassText?,
        val title: GlassText,
        val value: GlassText,
        val unit: GlassText?
    ) {
        /** Of the value with its unit. */
        val width = value.width + (if (unit == null) 0f else unit.width + UNIT_GAP)

        /** Where the title begins. */
        val start = if (mark == null) -ROW_EDGE else -ROW_EDGE + BADGE_SIZE + MARK_GAP
    }

    /**
     * The panel is laid out along x in the direction the language is read: rows begin on the left, or on the right with
     * -1.
     */
    private val direction = if (isRtl) -1f else 1f
    private val heading = typesetter.setRow(heading, HEADING_SIZE, isBold = true)
    private val rowHeight = min(ROW_HEIGHT, ROWS_HEIGHT / max(1, rows.size))

    /** How high over the panel's middle its top is. */
    private val top = (rows.size * rowHeight + 2 * PANEL_INSET) / 2
    private val lines = layOutRows(rows, rowHeight, top - PANEL_INSET, direction, typesetter)
    private val panel = GlassMesh.pane(
        Vec3(PANEL_WIDTH, 2 * top, PANEL_DEPTH),
        PANEL_CORNER,
        PANEL_RIM
    )
    private val badge = GlassMesh.squircle(BADGE_DEPTH)

    /** Of the panel with the heading over it. */
    val height get() = 2 * top + HEADING_GAP + heading.height

    /** The panel comes up from below at the start of [moment] and stands on [line]. */
    fun addTo(frame: GlassFrame, moment: GlassMoment, line: Float) {
        if (moment.time <= 0) return
        val entry = moment.progress(0.0, PANEL_RISE_DURATION)
        val pose = GlassPose(Vec3(0f, line + top - (1 - entry) * PANEL_RISE, 0f))
        frame.add(
            GlassBody(
                panel,
                pose,
                PANEL_TINT,
                GlassSurface.PANE,
                opacity = PANEL_OPACITY,
                castsShadow = false
            )
        )
        val place = Vec3(
            direction * ((heading.width - PANEL_WIDTH) / 2 + HEADING_INSET),
            top + HEADING_GAP + heading.height / 2,
            0f
        )
        frame.add(GlassFigures(heading, pose.placing(GlassPose(place)), opacity = HEADING_OPACITY))
        addLines(frame, moment, pose)
    }

    /** Slides the rows over the [panel] one after another. */
    private fun addLines(frame: GlassFrame, moment: GlassMoment, panel: GlassPose) {
        val edge = direction * ROW_EDGE
        // They are nearer to the viewer than the panel's outline and would look lower on it the lower the panel is
        val lift = -panel.position.y * ROW_DEPTH / EYE_DISTANCE
        val rows = panel.placing(GlassPose(Vec3(0f, lift, ROW_DEPTH)))
        lines.forEachIndexed { index, line ->
            val start = ROWS_START + ROW_DELAY * index
            val entry = moment.spring(start)
            val opacity = moment.progress(start, 0.4)
            if (index > 0) {
                val y = line.y + rowHeight / 2
                val ends =
                    listOf(rows.point(Vec3(line.start, y, 0f)), rows.point(Vec3(edge, y, 0f)))
                frame.add(GlassLine(ends, width = 0.6f, glow = 0f, opacity = 0.25f * opacity))
            }
            val slid = rows.placing(GlassPose(Vec3(direction * ROW_SHIFT * (1 - entry), 0f, 0f)))
            if (line.mark != null) {
                val place = Vec3(direction * BADGE_SIZE / 2 - edge, line.y, 2f)
                val badgePose = slid.placing(GlassPose(place, scale = BADGE_SIZE / 2 * entry))
                frame.add(
                    GlassBody(
                        badge,
                        badgePose,
                        line.tint,
                        GlassSurface.TILE,
                        opacity = opacity,
                        castsShadow = false
                    )
                )
                val markPose = slid.placing(GlassPose(place + Vec3.FRONT, scale = entry))
                frame.add(GlassFigures(line.mark, markPose, opacity = opacity))
            }
            frame.add(GlassFigures(line.title, slid.placing(line.titlePose), opacity = opacity))
            frame.add(GlassFigures(line.value, slid.placing(line.valuePose), opacity = opacity))
            if (line.unit != null) {
                frame.add(
                    GlassFigures(
                        line.unit,
                        slid.placing(line.unitPose),
                        opacity =
                            UNIT_OPACITY * opacity
                    )
                )
            }
        }
    }

    private companion object {
        /**
         * Lays the [rows] out from [top] down, their titles at the start and the values at the end. All of them have
         * one size, in which the longest fits.
         */
        fun layOutRows(
            rows: List<Row>,
            height: Float,
            top: Float,
            direction: Float,
            typesetter: GlassTypesetter
        ): List<Line> {
            val parts = rows.map { setTexts(it, typesetter) }
            val scale = parts.fold(1f) { least, part ->
                min(least, (ROW_EDGE - part.start) / (part.title.width + TEXT_GAP + part.width))
            }
            return parts.mapIndexed { index, part ->
                val y = top - (index + 0.5f) * height

                fun makePose(x: Float) = GlassPose(Vec3(x, y, 0f), scale = scale)

                // The unit stands on the left of the value in every language
                val valueMiddle = direction * (ROW_EDGE - part.width / 2 * scale)
                val inset = (part.width - part.value.width) / 2 * scale
                val unitInset = (part.width - (part.unit?.width ?: 0f)) / 2 * scale
                Line(
                    mark = part.mark,
                    tint = rows[index].badge.tint,
                    title = part.title,
                    value = part.value,
                    unit = part.unit,
                    titlePose = makePose(direction * (part.start + part.title.width / 2 * scale)),
                    valuePose = makePose(valueMiddle + inset),
                    unitPose = makePose(valueMiddle - unitInset),
                    start = direction * part.start,
                    y = y
                )
            }
        }

        private fun setTexts(row: Row, typesetter: GlassTypesetter) = Part(
            mark = row.mark?.let { mark ->
                val image = trimMark(mark)
                typesetter.setMark(image, MARK_SIZE * min(1f, image.height.toFloat() / image.width))
            },
            title = typesetter.setRow(row.title, TEXT_SIZE),
            value = typesetter.setRow(row.value, TEXT_SIZE, isBold = true),
            unit = row.unit?.let { typesetter.setMark(it, row.unitHeight) }
        )

        /** [image] without the empty margins around its shape. */
        private fun trimMark(image: Bitmap): Bitmap {
            val width = image.width
            val height = image.height
            val pixels = IntArray(width * height)
            image.getPixels(pixels, 0, width, 0, 0, width, height)
            var left = width
            var right = -1
            var top = height
            var bottom = -1
            for (index in pixels.indices) {
                if (Color.alpha(pixels[index]) == 0) continue
                val column = index % width
                val row = index / width
                left = min(left, column)
                right = max(right, column)
                top = min(top, row)
                bottom = max(bottom, row)
            }
            if (right < 0) return image
            return Bitmap.createBitmap(image, left, top, right - left + 1, bottom - top + 1)
        }
    }
}
