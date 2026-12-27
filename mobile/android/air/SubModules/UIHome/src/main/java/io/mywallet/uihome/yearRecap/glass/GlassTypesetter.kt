package io.mywallet.uihome.yearRecap.glass

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import kotlin.math.ceil
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** What the texts are set in, each at any size. */
internal class GlassFonts(
    val number: Typeface,
    /** Of texts as large as the numbers. */
    val title: Typeface,
    /** Of the small titles over the numbers. */
    val label: Typeface,
    /** Of a list's rows, and of their values and the title over them. */
    val row: Typeface,
    val boldRow: Typeface
)

/**
 * A line of text around its middle: x from its left edge to its right one, y from its baseline to the top of its
 * capitals.
 */
internal class GlassText(val glyphs: List<GlassGlyph>, val width: Float, val height: Float)

internal class GlassGlyph(
    val shape: GlassShape,
    /** The left bottom corner of the shape's quad and its size. */
    val x: Float,
    val y: Float,
    val width: Float,
    val height: Float,
    val opacity: Float = 1f
) {
    /** Scaled by [size] and moved, together with a baseline that starts at 0. */
    fun placed(size: Float, left: Float, bottom: Float, opacity: Float = this.opacity) =
        GlassGlyph(shape, left + x * size, bottom + y * size, width * size, height * size, opacity)
}

/** A shape drawn as how much of each pixel it covers, its rows from the top, kept until the GPU has it. */
internal class GlassShape(bitmap: Bitmap, val relief: GlassRelief?) {
    /** An `ALPHA_8` picture. */
    var bitmap: Bitmap? = bitmap
        private set

    fun freeCopy() {
        bitmap = null
    }
}

/**
 * The picture of a raised shape: its coverage, its relief and its shadow, in full numbers, as 8 bits would show the
 * relief's steps in its highlights. Its smaller copies come after it.
 */
internal class GlassRelief(val width: Int, val height: Int, levels: List<FloatArray>) {
    var levels: List<FloatBuffer> = levels.map {
        ByteBuffer.allocateDirect(
            it.size * 4
        ).order(ByteOrder.nativeOrder()).asFloatBuffer().put(it).apply {
            flip()
        }
    }
        private set

    fun freeCopies() {
        levels = emptyList()
    }

    companion object {
        /**
         * A tight and a wide rounding together make a soft edge round a face that swells just a little toward its middle.
         * They and the shadow are blurs of the shape, in ems.
         */
        private const val NEAR_BLUR = 0.016f
        private const val FAR_BLUR = 0.034f
        private const val NEAR_SHARE = 0.75f
        private const val SHADOW_BLUR = 0.03f

        /** How far a blur goes, in its sigmas. */
        private const val BLUR_REACH = 2.6f

        /** [em] is the pixels of the letters' size. */
        fun of(bitmap: Bitmap, em: Float): GlassRelief {
            val width = bitmap.width
            val height = bitmap.height
            val bytes = ByteArray(bitmap.rowBytes * height)
            bitmap.copyPixelsToBuffer(ByteBuffer.wrap(bytes))
            val mask = FloatArray(width * height) { index ->
                (bytes[index / width * bitmap.rowBytes + index % width].toInt() and 0xFF) / 255f
            }
            val near = blur(mask, width, height, em * NEAR_BLUR)
            val far = blur(mask, width, height, em * FAR_BLUR)
            val shadow = blur(mask, width, height, em * SHADOW_BLUR)
            val pixels = FloatArray(width * height * 4)
            for (index in mask.indices) {
                pixels[index * 4] = mask[index]
                pixels[index * 4 + 1] = NEAR_SHARE * near[index] + (1 - NEAR_SHARE) * far[index]
                pixels[index * 4 + 2] = shadow[index]
                pixels[index * 4 + 3] = 1f
            }
            val levels = arrayListOf(pixels)
            var levelWidth = width
            var levelHeight = height
            while (levelWidth > 1 || levelHeight > 1) {
                levels += halve(levels.last(), levelWidth, levelHeight)
                levelWidth = max(1, levelWidth / 2)
                levelHeight = max(1, levelHeight / 2)
            }
            return GlassRelief(width, height, levels)
        }

        private fun halve(source: FloatArray, width: Int, height: Int): FloatArray {
            val newWidth = max(1, width / 2)
            val newHeight = max(1, height / 2)
            val target = FloatArray(newWidth * newHeight * 4)
            for (row in 0 until newHeight) {
                val top = min(row * 2, height - 1)
                val bottom = min(row * 2 + 1, height - 1)
                for (column in 0 until newWidth) {
                    val left = min(column * 2, width - 1)
                    val right = min(column * 2 + 1, width - 1)
                    for (channel in 0 until 4) {
                        target[(row * newWidth + column) * 4 + channel] = 0.25f * (
                            source[(top * width + left) * 4 + channel] +
                                source[(top * width + right) * 4 + channel] +
                                source[(bottom * width + left) * 4 + channel] +
                                source[(bottom * width + right) * 4 + channel]
                            )
                    }
                }
            }
            return target
        }

        private fun blur(source: FloatArray, width: Int, height: Int, sigma: Float): FloatArray {
            val reach = ceil(sigma * BLUR_REACH).toInt()
            val kernel =
                FloatArray(2 * reach + 1) {
                    exp(-(it - reach) * (it - reach) / (2 * sigma * sigma))
                }
            val sum = kernel.sum()
            for (index in kernel.indices) kernel[index] /= sum
            val rows = FloatArray(source.size)
            for (row in 0 until height) {
                for (column in 0 until width) {
                    var value = 0f
                    for (index in kernel.indices) {
                        val from = (column + index - reach).coerceIn(0, width - 1)
                        value += source[row * width + from] * kernel[index]
                    }
                    rows[row * width + column] = value
                }
            }
            val target = FloatArray(source.size)
            for (row in 0 until height) {
                for (index in kernel.indices) {
                    val from = (row + index - reach).coerceIn(0, height - 1) * width
                    val weight = kernel[index]
                    for (column in 0 until width) {
                        target[row * width + column] +=
                            rows[from + column] * weight
                    }
                }
            }
            return target
        }
    }
}

/** Lays out text and keeps every shape it has drawn. Any thread can use it. */
internal class GlassTypesetter(private val fonts: GlassFonts) {
    private class Part(val text: String, val scale: Float, val opacity: Float)

    private class Metrics(val capHeight: Float, val digitWidth: Float)

    private data class ShapeKey(
        val text: String,
        val font: Typeface,
        val em: Float,
        val isRaised: Boolean
    )

    private data class LineKey(
        val text: String,
        val font: Typeface,
        val size: Float,
        val isRaised: Boolean,
        val evenness: Float = 0f
    )

    private val shapes = HashMap<ShapeKey, GlassGlyph?>()
    private val lines = HashMap<LineKey, GlassText>()
    private val widths = HashMap<Pair<String, Typeface>, Float>()
    private val metrics = HashMap<Typeface, Metrics>()
    private val paint = Paint(
        Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG or Paint.LINEAR_TEXT_FLAG
    ).apply {
        color = Color.WHITE
    }

    /**
     * An amount as the app writes it, with a smaller and paler fraction and currency than its whole part, and a sign that
     * joins it.
     */
    @Synchronized
    fun setAmount(amount: String, size: Float, evenness: Float = 0f): GlassText {
        val first = amount.indexOfFirst(Char::isDigit)
        if (first < 0) return setNumber(amount, size)
        val end = amount.indexOfLast(Char::isDigit) + 1
        val point = amount.lastIndexOf('.', end - 1).takeIf { it >= first } ?: end
        val start = amount.substring(0, first)
        val sign = start.trim()
        val isSigned = sign in SIGNS
        return setParts(
            listOf(
                Part(if (isSigned) "" else start, CURRENCY_SCALE, SECONDARY_OPACITY),
                Part((if (isSigned) sign else "") + amount.substring(first, point), 1f, 1f),
                Part(amount.substring(point, end), FRACTION_SCALE, SECONDARY_OPACITY),
                Part(amount.substring(end), CURRENCY_SCALE, SECONDARY_OPACITY)
            ),
            size,
            isRaised = false,
            evenness
        )
    }

    /**
     * [number] in the letters of the amounts, [size] points large. Figures with a depth need a text that [isRaised]. The
     * digits take equal widths at an [evenness] of 1, so a number that counts up keeps its place, and their own at 0.
     */
    @Synchronized
    fun setNumber(number: String, size: Float, isRaised: Boolean = false, evenness: Float = 0f) =
        setParts(listOf(Part(number, 1f, 1f)), size, isRaised, evenness)

    /** A small title over a page's number, lighter than the number. */
    @Synchronized
    fun setLabel(text: String) = setLine(text, fonts.label, LABEL_SIZE)

    /** A text of a list's row. */
    @Synchronized
    fun setRow(text: String, size: Float, isBold: Boolean = false) =
        setLine(text, if (isBold) fonts.boldRow else fonts.row, size)

    /** The lines of [text] as large as a page's number, or all smaller where one is wider than [width]. */
    @Synchronized
    fun setLargeText(text: String, width: Float): List<GlassText> {
        val texts = text.split('\n').filter(String::isNotEmpty)
        val lines = texts.map { setLine(it, fonts.title, NUMBER_SIZE) }
        val widest = lines.maxOfOrNull(GlassText::width) ?: 0f
        if (widest <= width) return lines
        return texts.map { setLine(it, fonts.title, NUMBER_SIZE * width / widest) }
    }

    /** The shape of [image], taken from its alpha, [size] points tall. */
    fun setMark(image: Bitmap, size: Float): GlassText {
        val margin = (NUMBER_EM * MARGIN).roundToInt()
        val width = NUMBER_EM * image.width / image.height
        val bitmap = Bitmap.createBitmap(
            ceil(width).toInt() + 2 * margin,
            NUMBER_EM.toInt() + 2 * margin,
            Bitmap.Config.ALPHA_8
        )
        Canvas(bitmap).drawBitmap(
            image,
            null,
            RectF(margin.toFloat(), margin.toFloat(), margin + width, margin + NUMBER_EM),
            Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
        )
        val scale = size / NUMBER_EM
        val glyph = GlassGlyph(
            GlassShape(bitmap, null),
            -bitmap.width * scale / 2,
            -bitmap.height * scale / 2,
            bitmap.width * scale,
            bitmap.height * scale
        )
        return GlassText(listOf(glyph), width * scale, size)
    }

    /** [parts] one after another, letter by letter, as most of them change while a number counts up. */
    private fun setParts(
        parts: List<Part>,
        size: Float,
        isRaised: Boolean,
        evenness: Float
    ): GlassText {
        val font = fonts.number
        val key = LineKey(parts.joinToString("|") { it.text }, font, size, isRaised, evenness)
        lines[key]?.let { return it }

        val (capHeight, digitWidth) = getMetrics(font).let { it.capHeight to it.digitWidth }
        val height = capHeight * size
        val glyphs = ArrayList<GlassGlyph>()
        val lefts = ArrayList<Float>()
        var width = 0f
        for (part in parts) {
            var previous = ""
            var index = 0
            while (index < part.text.length) {
                val letter = String(Character.toChars(part.text.codePointAt(index)))
                index += letter.length
                val own = measure(letter, font)
                val isDigit = letter[0].isDigit()
                val advance = if (isDigit) mix(own, digitWidth, evenness) else own
                if (previous.isNotEmpty() && !isDigit && !previous[0].isDigit()) {
                    width +=
                        (measure(previous + letter, font) - measure(previous, font) - own) *
                        part.scale *
                        size
                }
                previous = letter
                getShape(letter, font, NUMBER_EM, isRaised)?.let {
                    glyphs += it.placed(part.scale * size, 0f, -height / 2, part.opacity)
                    lefts += width + (advance - own) / 2 * part.scale * size
                }
                width += advance * part.scale * size
            }
        }
        val placed = glyphs.mapIndexed { index, glyph ->
            glyph.placed(1f, lefts[index] - width / 2, 0f)
        }
        return GlassText(placed, width, height).also { lines[key] = it }
    }

    /** The whole line is one shape, as letters of some scripts join and change places. */
    private fun setLine(text: String, font: Typeface, size: Float): GlassText {
        val key = LineKey(text, font, size, isRaised = false)
        lines[key]?.let { return it }

        val width = measure(text, font)
        val em = min(
            (size * TEXT_PIXELS_PER_POINT).coerceIn(LEAST_TEXT_EM, MOST_TEXT_EM),
            MOST_LINE_PIXELS / (width + 2 * MARGIN)
        )
        val height = getMetrics(font).capHeight * size
        val glyph = getShape(text, font, em, isRaised = false)?.placed(
            size,
            -width * size / 2,
            -height / 2
        )
        return GlassText(listOfNotNull(glyph), width * size, height).also { lines[key] = it }
    }

    /** The picture of [text] with a place for a size of 1, from the left end of its baseline. */
    private fun getShape(text: String, font: Typeface, em: Float, isRaised: Boolean): GlassGlyph? =
        shapes.getOrPut(ShapeKey(text, font, em, isRaised)) {
            paint.typeface = font
            paint.textSize = em
            val bounds = Rect()
            paint.getTextBounds(text, 0, text.length, bounds)
            if (bounds.isEmpty) return@getOrPut null
            val margin = em * MARGIN
            val left = floor(bounds.left - margin).toInt()
            val top = floor(bounds.top - margin).toInt()
            val width = ceil(bounds.right + margin).toInt() - left
            val height = ceil(bounds.bottom + margin).toInt() - top
            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ALPHA_8)
            Canvas(bitmap).drawText(text, -left.toFloat(), -top.toFloat(), paint)
            val shape = GlassShape(bitmap, if (isRaised) GlassRelief.of(bitmap, em) else null)
            GlassGlyph(shape, left / em, -(top + height) / em, width / em, height / em)
        }

    /** In ems. */
    private fun measure(text: String, font: Typeface) = widths.getOrPut(text to font) {
        paint.typeface = font
        paint.textSize = NUMBER_EM
        paint.measureText(text) / NUMBER_EM
    }

    private fun getMetrics(font: Typeface) = metrics.getOrPut(font) {
        paint.typeface = font
        paint.textSize = NUMBER_EM
        val bounds = Rect()
        paint.getTextBounds("H", 0, 1, bounds)
        Metrics(-bounds.top / NUMBER_EM, ('0'..'9').maxOf { measure(it.toString(), font) })
    }

    companion object {
        /** The letters of a page's large number, as large as those of the balance on the wallet's card. */
        const val NUMBER_SIZE = 56f

        /** How opaque an amount's fraction and its currency are next to its whole part, as in that balance. */
        const val SECONDARY_OPACITY = 0.75f

        /** Of the small title over a number, as opaque as the page's text under the number. */
        const val LABEL_OPACITY = 0.88f

        /** The letters of a small title over a page's number. */
        private const val LABEL_SIZE = 24f

        /** How large an amount's fraction and its currency are next to its whole part. */
        private const val FRACTION_SCALE = 40 / 56f
        private const val CURRENCY_SCALE = 48 / 56f
        private val SIGNS = listOf("+", "-", "−")

        /** Pixels that the letters of a number take in their pictures. */
        private const val NUMBER_EM = 256f

        /** Pixels in a point of other texts, and the least and the most that their letters take. */
        private const val TEXT_PIXELS_PER_POINT = 4f
        private const val LEAST_TEXT_EM = 96f
        private const val MOST_TEXT_EM = 224f
        private const val MOST_LINE_PIXELS = 2048f

        /** Around a shape, in ems, for its soft shadow. */
        private const val MARGIN = 0.12f
    }
}
