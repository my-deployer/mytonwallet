package io.mywallet.app_air.uifutures.viewControllers.futures.onboarding

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import androidx.core.graphics.PathParser
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

// The boards' screen, in the design units every scene draws in
internal const val BOARD_WIDTH = 402f

// The Receive header's polygons, drawn over a 402 x 360 box stretched past the screen's edges
private const val POLYGON_WIDTH = 402f
private const val POLYGON_HEIGHT = 360f
private const val OVERSCAN = 140f
private val POLYGONS = listOf(
    floatArrayOf(0f, -4.01f, 275.46f, -4.01f, 223.46f, 176.63f, 0f, 225f),
    floatArrayOf(155.48f, -7.57f, 402f, -7.57f, 402f, 160.61f, 203.03f, 208.51f, 127.45f, 176.05f),
    floatArrayOf(178.54f, 206.09f, 402f, 157.72f, 402f, 360f, 126.54f, 360f),
    floatArrayOf(0f, 223.45f, 198.97f, 175.54f, 292.82f, 208.01f, 246.52f, 360.45f, 0f, 360.45f)
)

// A page's mesh is blurred by 100 units. A mesh is drawn into a bitmap of one pixel per 1/12.5 of
// its blur (8 units for a page), far enough past its box that the blur's edges never show, and
// box-blurred three times per axis, which approximates the Gaussian (sigma 12.5 px)
private const val PAGE_MESH_BLUR = 100f
private const val MESH_BLUR_SIGMA = 12.5f
private const val MESH_MARGIN_PER_BLUR = 4.4f
private const val MESH_BLUR_RADIUS = 12
private const val MESH_BLUR_PASSES = 3
private const val DRIFT_PERIOD = 14.0
private const val DRIFT_X = -18f
private const val DRIFT_Y = 14f
private const val DRIFT_SCALE = 0.04f

// One column of icons in the middle of each margin, largest and strongest level with the card;
// the left one flows up and the right one down, 12 units a second, and an icon fades in and out
// over half a step at the column's ends
private const val ICON_PEAK_SIZE = 18f
private const val ICON_MIN_SIZE = 12f
private const val ICON_PEAK_OPACITY = 0.55f
private const val ICON_FADE = 0.7f
private const val ICON_STEP = 58f
private const val ICON_REACH = 40f
private const val ICON_OVERHANG = 0.4f
private const val ICON_VIEWPORT = 24f
private const val FLOW_SPEED = 12.0
private const val ALERT_DOT_X = 12f
private const val ALERT_DOT_RADIUS = 1.75f

/** A page's field: a base, four polygon colors and the strength its icons need to read alike. */
internal enum class StoryField(val base: Int, val colors: IntArray, val iconStrength: Float) {
    BLUE(0xFF1A74D2.toInt(), colors(0xFF2AAAF6, 0xFF1A7FE0, 0xFF2245C2, 0xFF1868CC), 0.37f),
    GREEN(0xFF25AE4C.toInt(), colors(0xFF5EE07A, 0xFF34C759, 0xFF12893C, 0xFF189843), 0.625f),
    RED(0xFFEE3A2F.toInt(), colors(0xFFFF7A5E, 0xFFFF3B30, 0xFFD2231B, 0xFFE02D26), 0.618f),
    NAVY(0xFF0E1621.toInt(), colors(0xFF264676, 0xFF0E1621, 0xFF172036, 0xFF111B2B), 0.216f)
}

private fun colors(vararg values: Long) = IntArray(values.size) { values[it].toInt() }

/** 24 x 24 line icons with 2-unit round strokes, the app's line-icon language. */
internal enum class StoryIcon(
    private val pathData: String,
    val strokeWidth: Float = 2f,
    val dotY: Float? = null
) {
    UP("M3 16.5l5.5-5.5 4 4L21 6.5m0 0h-6m6 0v6"),
    DOWN("M3 7.5l5.5 5.5 4-4L21 17.5m0 0h-6m6 0v-6"),
    INFINITY(
        "M12 12c-2.1-2.8-4.1-4.2-6-4.2a4.2 4.2 0 1 0 0 8.4c1.9 0 3.9-1.4 6-4.2z" +
            "m0 0c2.1 2.8 4.1 4.2 6 4.2a4.2 4.2 0 1 0 0-8.4c-1.9 0-3.9 1.4-6 4.2z"
    ),
    TIMES("M5.5 5.5l13 13M18.5 5.5l-13 13"),

    // A lone stroke carries less ink than the other glyphs, so the mark is taller and heavier
    ALERT("M12 2.8v12", strokeWidth = 2.8f, dotY = 20.2f),
    PERCENT(
        "M19 5L5 19M4.1 6.8a2.7 2.7 0 1 0 5.4 0a2.7 2.7 0 1 0 -5.4 0" +
            "M14.5 17.2a2.7 2.7 0 1 0 5.4 0a2.7 2.7 0 1 0 -5.4 0"
    );

    val path: Path by lazy { PathParser.createPathFromPathData(pathData) }
}

/**
 * A page's background, the same on every platform: the Receive header's polygons in the page's
 * colors under a heavy blur, slowly drifting, and a column of the page's icons on each side of the
 * scene, flowing past it.
 */
internal class FuturesStoryBackground(private val page: FuturesStoryPage) {
    private var mesh: Bitmap? = null
    private val meshTarget = RectF()
    private val meshPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val iconStroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    private val iconFill = Paint(Paint.ANTI_ALIAS_FLAG)
    private var meshWidth = 0
    private var meshHeight = 0
    private var unit = 1f

    // The icon columns: where they stand, the card's middle they swell beside, how far from it
    // they reach and the band they stay in
    private var columns = emptyList<Column>()
    private var middle = 0f
    private var reach = 1f
    private var bandTop = 0f
    private var bandBottom = 0f

    /** [direction] is -1 for a column flowing up, 1 for one flowing down. */
    private class Column(val x: Float, val direction: Int)

    /** [card] is the scene's box on screen; icons stay between [top] and [bottom]. */
    fun layout(width: Int, height: Int, unit: Float, card: RectF, top: Float, bottom: Float) {
        if (width != meshWidth || height != meshHeight || unit != this.unit) {
            meshWidth = width
            meshHeight = height
            this.unit = unit
            mesh = makeMesh(height / unit)
        }
        placeColumns(width, card, top, bottom)
    }

    /**
     * [time] is `null` for the last frame, which stands still; [flow] is the seconds the icons
     * have flowed, on the stories' clock, so pages line up. [columnsMove] carries the columns from
     * where they rest, on screen, if they stand elsewhere.
     */
    fun draw(canvas: Canvas, time: Double?, flow: Double, columnsMove: Matrix? = null) {
        canvas.drawColor(page.field.base)
        mesh?.let { drawMesh(canvas, it, time) }
        val offset = (flow * FLOW_SPEED).toFloat() * unit
        // The columns go along with the card, as [columnsMove] carries it, while a source's card
        // turns into it
        val count = canvas.save()
        columnsMove?.let(canvas::concat)
        for (column in columns) drawColumn(canvas, column.x, offset * column.direction)
        canvas.restoreToCount(count)
    }

    // The column's icons sit a step apart from the card's middle, moved by [shift]; each keeps its
    // kind as it flows, and its size and strength follow its height
    private fun drawColumn(canvas: Canvas, x: Float, shift: Float) {
        val step = ICON_STEP * unit
        val start = max(middle - reach, bandTop)
        val end = min(middle + reach, bandBottom)
        val edge = step / 2
        val strength = page.field.iconStrength * page.iconScale
        val kinds = page.icons
        val first = ceil((start - middle - shift) / step).toInt()
        val last = floor((end - middle - shift) / step).toInt()
        for (row in first..last) {
            val y = middle + row * step + shift
            val distance = min(1f, abs(y - middle) / reach)
            val ends = min(1f, min(y - start, end - y) / edge).coerceAtLeast(0f)
            val opacity = ICON_PEAK_OPACITY * (1 - ICON_FADE * distance) * strength * ends
            if (opacity <= 0) continue
            val size = (ICON_PEAK_SIZE - (ICON_PEAK_SIZE - ICON_MIN_SIZE) * distance) * unit
            val icon = kinds[Math.floorMod(row, kinds.size)]
            canvas.save()
            canvas.translate(x - size / 2, y - size / 2)
            canvas.scale(size / ICON_VIEWPORT, size / ICON_VIEWPORT)
            iconStroke.strokeWidth = icon.strokeWidth
            iconStroke.color = fade(Color.WHITE, opacity.toDouble())
            canvas.drawPath(icon.path, iconStroke)
            icon.dotY?.let {
                iconFill.color = fade(Color.WHITE, opacity.toDouble())
                canvas.drawCircle(ALERT_DOT_X, it, ALERT_DOT_RADIUS, iconFill)
            }
            canvas.restore()
        }
    }

    private fun drawMesh(canvas: Canvas, mesh: Bitmap, time: Double?) {
        val drift = time?.let { alternateSoftly(it / DRIFT_PERIOD).toFloat() } ?: 0f
        val centerX = meshWidth / 2f
        val centerY = meshHeight / 2f
        val scale = 1 + DRIFT_SCALE * drift
        canvas.save()
        canvas.translate(centerX + DRIFT_X * drift * unit, centerY + DRIFT_Y * drift * unit)
        canvas.scale(scale, scale)
        canvas.translate(-centerX, -centerY)
        canvas.drawBitmap(mesh, null, meshTarget, meshPaint)
        canvas.restore()
    }

    private fun makeMesh(screenHeight: Float): Bitmap {
        val bitmap = makeStoryMesh(
            page.field,
            BOARD_WIDTH,
            screenHeight,
            OVERSCAN,
            PAGE_MESH_BLUR,
            meshTarget
        )
        meshTarget.set(
            meshTarget.left * unit,
            meshTarget.top * unit,
            meshTarget.right * unit,
            meshTarget.bottom * unit
        )
        return bitmap
    }

    // A column in the middle of each margin, unless the margin is too narrow for the icons
    private fun placeColumns(width: Int, card: RectF, top: Float, bottom: Float) {
        middle = card.centerY()
        reach = card.height() / 2 + ICON_REACH * unit
        bandTop = top
        bandBottom = bottom
        val size = ICON_PEAK_SIZE * unit
        val inset = card.left / 2
        columns = listOf(Column(card.left - inset, -1), Column(card.right + inset, 1)).filter {
            it.x - size / 2 >= -size * ICON_OVERHANG &&
                it.x + size / 2 <= width + size * ICON_OVERHANG
        }
    }
}

/** An `ease-in-out` that runs forward and back, as CSS `alternate` plays it. */
internal fun alternateSoftly(cycles: Double): Double {
    val iteration = floor(cycles)
    val progress = cycles - iteration
    val directed = if (iteration.toLong() % 2 == 0L) progress else 1 - progress
    return StoryEase.SOFT_IN_OUT.ease(directed)
}

/**
 * The blurred mesh over a [width] x [height] box in units: the Receive header's polygons in the
 * [field]'s colors, stretched [overscan] past each edge and blurred by [blur] units. The bitmap
 * reaches past the box, so the blur's edges never show; [target] receives where it goes, in units.
 */
internal fun makeStoryMesh(
    field: StoryField,
    width: Float,
    height: Float,
    overscan: Float,
    blur: Float,
    target: RectF
): Bitmap {
    val step = blur / MESH_BLUR_SIGMA
    val margin = blur * MESH_MARGIN_PER_BLUR
    val bitmapWidth = ceil((width + 2 * margin) / step).toInt()
    val bitmapHeight = ceil((height + 2 * margin) / step).toInt()
    val bitmap = Bitmap.createBitmap(bitmapWidth, bitmapHeight, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    canvas.scale(1 / step, 1 / step)
    canvas.translate(margin, margin)
    // The base fills the margin too: compositing over it before the blur is the same as after
    canvas.drawColor(field.base)
    val scaleX = (width + 2 * overscan) / POLYGON_WIDTH
    val scaleY = (height + 2 * overscan) / POLYGON_HEIGHT
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    val path = Path()
    POLYGONS.forEachIndexed { index, points ->
        path.reset()
        for (i in points.indices step 2) {
            val x = points[i] * scaleX - overscan
            val y = points[i + 1] * scaleY - overscan
            if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        path.close()
        paint.color = field.colors[index]
        canvas.drawPath(path, paint)
    }
    blur(bitmap)
    target.set(-margin, -margin, bitmapWidth * step - margin, bitmapHeight * step - margin)
    return bitmap
}

private fun blur(bitmap: Bitmap) {
    val width = bitmap.width
    val height = bitmap.height
    val pixels = IntArray(width * height)
    val scratch = IntArray(width * height)
    bitmap.getPixels(pixels, 0, width, 0, 0, width, height)
    repeat(MESH_BLUR_PASSES) {
        blurRows(pixels, scratch, width, height)
        blurRows(scratch, pixels, height, width)
    }
    bitmap.setPixels(pixels, 0, width, 0, 0, width, height)
}

/** Box-blurs each row of the opaque [source] ([width] x [height]), writing it transposed. */
private fun blurRows(source: IntArray, target: IntArray, width: Int, height: Int) {
    val size = 2 * MESH_BLUR_RADIUS + 1
    for (y in 0 until height) {
        val row = y * width
        var red = 0
        var green = 0
        var blue = 0
        for (i in -MESH_BLUR_RADIUS..MESH_BLUR_RADIUS) {
            val color = source[row + i.coerceIn(0, width - 1)]
            red += (color shr 16) and 0xFF
            green += (color shr 8) and 0xFF
            blue += color and 0xFF
        }
        for (x in 0 until width) {
            target[x * height + y] =
                (0xFF shl 24) or ((red / size) shl 16) or ((green / size) shl 8) or
                (blue / size)
            val added = source[row + (x + MESH_BLUR_RADIUS + 1).coerceAtMost(width - 1)]
            val removed = source[row + (x - MESH_BLUR_RADIUS).coerceAtLeast(0)]
            red += ((added shr 16) and 0xFF) - ((removed shr 16) and 0xFF)
            green += ((added shr 8) and 0xFF) - ((removed shr 8) and 0xFF)
            blue += (added and 0xFF) - (removed and 0xFF)
        }
    }
}
