package io.mywallet.app_air.uicomponents.extensions

import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

private const val SUPERELLIPSE_SMOOTHING = 0.6f

fun Path.addCircleRect(r: Rect, dir: Path.Direction) {
    this.addCircle(r.exactCenterX(), r.exactCenterY(), maxOf(r.width(), r.height()) / 2f, dir)
}

/**
 * A rounded rect with continuous (superellipse) corners, as iOS and Figma's corner smoothing draw
 * them: each corner is an arc of [radius] between two cubic curves. A radius of half the shorter
 * side gives a plain capsule.
 */
fun Path.addSuperellipse(
    left: Float,
    top: Float,
    width: Float,
    height: Float,
    radius: Float,
    smoothing: Float = SUPERELLIPSE_SMOOTHING
) {
    val budget = min(width, height) / 2
    val r = min(radius, budget)
    if (r <= 0f) {
        addRect(left, top, left + width, top + height, Path.Direction.CW)
        return
    }
    val p = min((1 + smoothing) * r, budget)
    val cornerSmoothing = min(smoothing, budget / r - 1)
    val arcMeasure = 90 * (1 - cornerSmoothing)
    val arc = sin(Math.toRadians(arcMeasure / 2.0)).toFloat() * r * sqrt(2f)
    val alpha = (90 - arcMeasure) / 2
    val p3ToP4 = r * tan(Math.toRadians(alpha / 2.0)).toFloat()
    val beta = Math.toRadians(45.0 * cornerSmoothing)
    val c = p3ToP4 * cos(beta).toFloat()
    val d = c * tan(beta).toFloat()
    val b = (p - arc - c - d) / 3
    val a = 2 * b
    val right = left + width
    val bottom = top + height
    val oval = RectF()

    moveTo(right - p, top)
    cubicTo(right - p + a, top, right - p + a + b, top, right - p + a + b + c, top + d)
    oval.set(right - 2 * r, top, right, top + 2 * r)
    arcTo(oval, -90 + alpha, arcMeasure, false)
    cubicTo(right, top + p - a - b, right, top + p - a, right, top + p)
    lineTo(right, bottom - p)
    cubicTo(right, bottom - p + a, right, bottom - p + a + b, right - d, bottom - p + a + b + c)
    oval.set(right - 2 * r, bottom - 2 * r, right, bottom)
    arcTo(oval, alpha, arcMeasure, false)
    cubicTo(right - p + a + b, bottom, right - p + a, bottom, right - p, bottom)
    lineTo(left + p, bottom)
    cubicTo(left + p - a, bottom, left + p - a - b, bottom, left + p - a - b - c, bottom - d)
    oval.set(left, bottom - 2 * r, left + 2 * r, bottom)
    arcTo(oval, 90 + alpha, arcMeasure, false)
    cubicTo(left, bottom - p + a + b, left, bottom - p + a, left, bottom - p)
    lineTo(left, top + p)
    cubicTo(left, top + p - a, left, top + p - a - b, left + d, top + p - a - b - c)
    oval.set(left, top, left + 2 * r, top + 2 * r)
    arcTo(oval, 180 + alpha, arcMeasure, false)
    cubicTo(left + p - a - b, top, left + p - a, top, left + p, top)
    close()
}
