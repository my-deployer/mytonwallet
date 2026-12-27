package io.mywallet.app_air.uicomponents.commonViews.successToast

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RectF
import android.view.View
import androidx.core.graphics.createBitmap
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Assets with a body, each a coin or a rounded tile as its picture is, turning about its upright axis by its angle as
 * [View.setRotationY] turns a flat picture: its picture on the face, and an edge in the colors of the picture's rim.
 * Each stands in its place in the view, its face at rest the size of its flat picture. Several, as a row of NFTs, draw
 * in their order, the later over the earlier however they turn, as the row lies. An asset of a row whose picture has
 * no outline to give it a body turns flat among them.
 */
@SuppressLint("ViewConstructor")
internal class SolidAssetView(context: Context, private val solids: List<Solid>) : View(context) {

    /** A rounded square, its corners' radius a share of its half-width: 1 for a disc */
    class Shape(val corner: Float) {
        // How far a point, in half-widths from the middle, lies outside the outline, or inside it if negative
        fun distanceOutside(x: Float, y: Float): Float {
            val straight = 1f - corner
            val overX = abs(x) - straight
            val overY = abs(y) - straight
            return hypot(max(overX, 0f), max(overY, 0f)) + min(max(overX, overY), 0f) - corner
        }

        // How far the outline reaches from the upright middle line at a height, both in half-widths
        fun reachAt(y: Float): Float {
            val straight = 1f - corner
            val over = abs(y) - straight
            if (over <= 0f) return 1f
            return straight + sqrt(max(corner * corner - over * over, 0f))
        }
    }

    /**
     * An asset to turn: its [picture], whose outline is [shape], [halfThickness] of its half-width each side of its
     * middle, in the middle of [place] in the view, [inset] in from each side. Without a shape it is flat, the picture
     * as it is, of no thickness.
     */
    class Solid(
        picture: Bitmap,
        internal val shape: Shape?,
        halfThickness: Float,
        internal val place: RectF,
        internal val inset: Int
    ) {
        internal var angle = 0f
        internal val halfThickness = if (shape == null) 0f else halfThickness
        internal val half = (min(place.width(), place.height()) - 2 * inset) / 2f
        internal val size = min(picture.width, picture.height)
        internal val face = if (shape == null) picture else makeFace(picture, shape, size)
        internal val rows =
            if (shape == null) 0 else (size / ROW_STEP_PX).roundToInt().coerceIn(MIN_ROWS, MAX_ROWS)

        // The rim's color on each row of the asset, on its left and on its right
        internal val leftColors = IntArray(rows)
        internal val rightColors = IntArray(rows)

        init {
            shape?.let { sampleRim(it) }
        }

        // The face's colors a little inside its outline, darker, as the edge shows them
        private fun sampleRim(shape: Shape) {
            val middle = size / 2f
            val reach = middle * RIM_SAMPLE
            for (row in 0 until rows) {
                val y = -1f + (2 * row + 1f) / rows
                val x = shape.reachAt(y)
                val pixelY = (middle + y * reach).toInt().coerceIn(0, size - 1)
                leftColors[row] =
                    shade(face.getPixel((middle - x * reach).toInt().coerceIn(0, size - 1), pixelY))
                rightColors[row] =
                    shade(face.getPixel((middle + x * reach).toInt().coerceIn(0, size - 1), pixelY))
            }
        }
    }

    private val facePaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val edgePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { strokeCap = Paint.Cap.BUTT }
    private val matrix = Matrix()
    private val source = FloatArray(CORNERS * 2)
    private val target = FloatArray(CORNERS * 2)
    private val front = FloatArray(2)
    private val back = FloatArray(2)

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    /** Turns the solid at [position] by [angle] degrees */
    fun setAngle(position: Int, angle: Float) {
        val solid = solids.getOrNull(position) ?: return
        if (solid.angle == angle) return
        solid.angle = angle
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        solids.forEach { solid -> getProjection(solid)?.let { draw(canvas, solid, it) } }
    }

    /**
     * The solid, [half] its width, its middle at [centerX] and [centerY], turned by an angle of [cos] and [sin] about
     * its middle, [depth] behind its face, which at rest stands [distance] from the eye
     */
    private class Projection(
        val centerX: Float,
        val centerY: Float,
        val half: Float,
        val depth: Float,
        val cos: Float,
        val sin: Float,
        val distance: Float
    )

    private fun getProjection(solid: Solid): Projection? {
        if (solid.half <= 0f) return null
        // Past its edge an asset shows its other face, the same picture read the right way round, so it draws as turned
        // back by half a turn, its face always toward the eye
        val turn = Math.toRadians(
            (solid.angle - HALF_TURN * (solid.angle / HALF_TURN).roundToInt()).toDouble()
        )
        return Projection(
            centerX = solid.place.centerX(),
            centerY = solid.place.centerY(),
            half = solid.half,
            depth = solid.half * solid.halfThickness,
            cos = cos(turn).toFloat(),
            sin = sin(turn).toFloat(),
            distance = solid.place.width() * CAMERA_DISTANCE_WIDTHS
        )
    }

    private fun draw(canvas: Canvas, solid: Solid, projection: Projection) {
        val shape = solid.shape
        if (shape != null) {
            // The side turning away first, so the side turning toward the eye covers it where the two meet
            val sides = if (projection.sin >= 0f) SIDES_LEFT_FIRST else SIDES_RIGHT_FIRST
            sides.forEach { edgeSide -> drawEdge(canvas, solid, shape, projection, edgeSide) }
        }
        drawFace(canvas, solid, projection)
    }

    // Where a point of the solid, [depth] behind its middle, shows in the view
    private fun project(
        projection: Projection,
        x: Float,
        y: Float,
        depth: Float,
        into: FloatArray
    ) {
        val turnedX = x * projection.cos + depth * projection.sin
        val turnedDepth = depth * projection.cos - x * projection.sin
        val scale = projection.distance / (projection.distance + projection.depth + turnedDepth)
        into[0] = projection.centerX + turnedX * scale
        into[1] = projection.centerY + y * scale
    }

    /**
     * One side of the edge, row by row: each row's line runs from the outline of the face to the outline of the back,
     * so they close up into a surface at any angle
     */
    private fun drawEdge(
        canvas: Canvas,
        solid: Solid,
        shape: Shape,
        projection: Projection,
        side: Int
    ) {
        val half = projection.half
        val step = 2 * half / solid.rows
        edgePaint.strokeWidth = step * ROW_OVERLAP
        val colors = if (side < 0) solid.leftColors else solid.rightColors
        for (row in 0 until solid.rows) {
            val y = -half + (row + 0.5f) * step
            val x = side * half * shape.reachAt(y / half)
            project(projection, x, y, -projection.depth, front)
            project(projection, x, y, projection.depth, back)
            edgePaint.color = colors[row]
            canvas.drawLine(front[0], front[1], back[0], back[1], edgePaint)
        }
    }

    private fun drawFace(canvas: Canvas, solid: Solid, projection: Projection) {
        // Near a quarter turn the face, lying before the middle, turns away from the eye a little before the middle
        // does, and the edge alone shows
        if (projection.cos * (projection.distance + projection.depth) <= projection.depth) return
        val half = projection.half
        val size = solid.size.toFloat()
        for (corner in 0 until CORNERS) {
            val x = if (corner == 1 || corner == 2) half else -half
            val y = if (corner >= 2) half else -half
            project(projection, x, y, -projection.depth, front)
            target[corner * 2] = front[0]
            target[corner * 2 + 1] = front[1]
            source[corner * 2] = if (x > 0f) size else 0f
            source[corner * 2 + 1] = if (y > 0f) size else 0f
        }
        if (!matrix.setPolyToPoly(source, 0, target, 0, CORNERS)) return
        canvas.save()
        canvas.concat(matrix)
        canvas.drawBitmap(solid.face, 0f, 0f, facePaint)
        canvas.restore()
    }

    companion object {
        // The picture in its outline, whatever stood around it cut away
        private fun makeFace(picture: Bitmap, shape: Shape, size: Int): Bitmap {
            val image = createBitmap(size, size)
            val canvas = Canvas(image)
            val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
            val radius = shape.corner * size / 2f
            canvas.drawRoundRect(0f, 0f, size.toFloat(), size.toFloat(), radius, radius, paint)
            paint.xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC_IN)
            canvas.drawBitmap(
                picture,
                (size - picture.width) / 2f,
                (size - picture.height) / 2f,
                paint
            )
            return image
        }

        private fun shade(color: Int) = Color.argb(
            Color.alpha(color),
            (Color.red(color) * EDGE_BRIGHTNESS).roundToInt(),
            (Color.green(color) * EDGE_BRIGHTNESS).roundToInt(),
            (Color.blue(color) * EDGE_BRIGHTNESS).roundToInt()
        )

        // A coin as thick as iOS's and Classic's, 0.14 of its radius each side of its middle, and an NFT thinner, as
        // a card
        const val COIN_HALF_THICKNESS = 0.14f
        const val CARD_HALF_THICKNESS = 0.06f

        /**
         * The picture's outline, if it is a disc or a rounded square, opaque throughout, as the asset has no holes: a
         * glyph on a clear ground or a placeholder's initials would show through, so they stay flat
         */
        fun shapeOf(picture: Bitmap): Shape? {
            val sample = runCatching {
                Bitmap.createScaledBitmap(picture, SAMPLE_SIDE, SAMPLE_SIDE, true)
            }.getOrNull() ?: return null
            val pixels = IntArray(SAMPLE_SIDE * SAMPLE_SIDE)
            sample.getPixels(pixels, 0, SAMPLE_SIDE, 0, 0, SAMPLE_SIDE, SAMPLE_SIDE)
            if (sample !== picture) sample.recycle()
            val shape = Shape(measureCorner(pixels) ?: return null)
            val middle = SAMPLE_SIDE / 2f
            val fits = pixels.withIndex().all { (index, pixel) ->
                val x = (index % SAMPLE_SIDE + 0.5f - middle) / middle
                val y = (index / SAMPLE_SIDE + 0.5f - middle) / middle
                val outside = shape.distanceOutside(x, y)
                when {
                    outside < -OPAQUE_INSET -> Color.alpha(pixel) >= OPAQUE_ALPHA
                    outside > CLEAR_MARGIN -> Color.alpha(pixel) <= CLEAR_ALPHA
                    else -> true
                }
            }
            return shape.takeIf { fits }
        }

        /**
         * The corners' radius from how far the picture reaches along its diagonals from the middle: √2 half-widths for
         * a square, 1 for a disc. Where the picture's alpha crosses half, between two samples, is its outline.
         */
        private fun measureCorner(pixels: IntArray): Float? {
            val middle = SAMPLE_SIDE / 2f
            val reaches = DIAGONALS.map { (towardX, towardY) ->
                var outer = 0
                var reach: Float? = null
                for (step in 1..SAMPLE_SIDE / 2) {
                    val distance = middle - step + 0.5f
                    val x = (middle + towardX * distance).toInt()
                    val y = (middle + towardY * distance).toInt()
                    val alpha = Color.alpha(pixels[y * SAMPLE_SIDE + x])
                    if (alpha > CLEAR_ALPHA) {
                        val crossing = if (step == 1) {
                            middle
                        } else {
                            distance + 1f - (CLEAR_ALPHA - outer).toFloat() / (alpha - outer)
                        }
                        reach = crossing * SQRT_2 / middle
                        break
                    }
                    outer = alpha
                }
                reach ?: return null
            }
            val corner = ((SQRT_2 - reaches.average().toFloat()) / (SQRT_2 - 1f)).coerceIn(0f, 1f)
            return if (corner > ROUND_CORNER) 1f else corner
        }

        private const val SAMPLE_SIDE = 64
        private const val SQRT_2 = 1.4142135f
        private val DIAGONALS = listOf(-1 to -1, 1 to -1, 1 to 1, -1 to 1)

        // Corners rounder than this are a disc's, the picture's own antialiasing aside
        private const val ROUND_CORNER = 0.9f

        // An asset is opaque from 15% of its half-width inside its outline, and clear from 7.5% outside it
        private const val OPAQUE_INSET = 0.15f
        private const val CLEAR_MARGIN = 0.075f
        private const val OPAQUE_ALPHA = 240
        private const val CLEAR_ALPHA = 128

        private const val CORNERS = 4
        private const val HALF_TURN = 180f

        // As far from the face as twice the view's width, as the flat picture sets its camera
        private const val CAMERA_DISTANCE_WIDTHS = 2f
        private val SIDES_LEFT_FIRST = intArrayOf(-1, 1)
        private val SIDES_RIGHT_FIRST = intArrayOf(1, -1)

        // A row of the edge every pixel and a half of the picture, each a little wider than its step, so no seam shows
        private const val ROW_STEP_PX = 1.5f
        private const val MIN_ROWS = 32
        private const val MAX_ROWS = 192
        private const val ROW_OVERLAP = 1.4f

        // The edge is the face's rim at 62% of its brightness, as Classic's
        private const val EDGE_BRIGHTNESS = 0.62f
        private const val RIM_SAMPLE = 0.9f
    }
}
