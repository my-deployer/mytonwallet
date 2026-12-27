package io.mywallet.app_air.uicomponents.widgets.stories

import kotlin.math.abs
import kotlin.math.max

/**
 * Puts into [out] the 3 by 3 perspective mapping, row by row as `Matrix.setValues` takes it, that
 * takes a [width] by [height] rectangle at the origin onto the quad [corners], x then y, clockwise
 * from the top left: each corner of the rectangle onto that corner, straight lines staying
 * straight. On a rectangle it only scales and moves.
 */
internal fun mapRectToQuad(width: Float, height: Float, corners: FloatArray, out: FloatArray) {
    val x0 = corners[0].toDouble()
    val y0 = corners[1].toDouble()
    val x1 = corners[2].toDouble()
    val y1 = corners[3].toDouble()
    val x2 = corners[4].toDouble()
    val y2 = corners[5].toDouble()
    val x3 = corners[6].toDouble()
    val y3 = corners[7].toDouble()
    // The unit square onto the quad, as Heckbert's projective mapping solves it
    val sumX = x0 - x1 + x2 - x3
    val sumY = y0 - y1 + y2 - y3
    val dx1 = x1 - x2
    val dx2 = x3 - x2
    val dy1 = y1 - y2
    val dy2 = y3 - y2
    val det = dx1 * dy2 - dx2 * dy1
    val isPerspective = (abs(sumX) > EPSILON || abs(sumY) > EPSILON) && abs(det) > EPSILON
    val g = if (isPerspective) (sumX * dy2 - dx2 * sumY) / det else 0.0
    val h = if (isPerspective) (dx1 * sumY - sumX * dy1) / det else 0.0
    val a = x1 - x0 + g * x1
    val b = x3 - x0 + h * x3
    val d = y1 - y0 + g * y1
    val e = y3 - y0 + h * y3
    // Then the rectangle onto the unit square
    val scaleX = 1.0 / max(width, 1f)
    val scaleY = 1.0 / max(height, 1f)
    out[0] = (a * scaleX).toFloat()
    out[1] = (b * scaleY).toFloat()
    out[2] = x0.toFloat()
    out[3] = (d * scaleX).toFloat()
    out[4] = (e * scaleY).toFloat()
    out[5] = y0.toFloat()
    out[6] = (g * scaleX).toFloat()
    out[7] = (h * scaleY).toFloat()
    out[8] = 1f
}

/**
 * How content [contentWidth] by [contentHeight] fills a window [windowWidth] by [windowHeight]:
 * scaled evenly as little as covers it, centred across, and down on its top edge if [isOnTop],
 * otherwise centred, so whatever it has beyond the window is cut off its bottom or its ends. Puts
 * the scale, then where the content's top left corner stands in the window, into [out].
 */
internal fun fillWindow(
    windowWidth: Float,
    windowHeight: Float,
    contentWidth: Float,
    contentHeight: Float,
    isOnTop: Boolean,
    out: FloatArray
) {
    val scale = max(windowWidth / max(contentWidth, 1f), windowHeight / max(contentHeight, 1f))
    out[0] = scale
    out[1] = (windowWidth - contentWidth * scale) / 2
    out[2] = if (isOnTop) 0f else (windowHeight - contentHeight * scale) / 2
}

private const val EPSILON = 1e-9
