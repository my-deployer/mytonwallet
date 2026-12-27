package io.mywallet.uihome.yearRecap.glass

import kotlin.math.max
import kotlin.math.sqrt

/** A smooth curve through [controls], without loops at sharp turns, in [steps] from each of them to the next. */
@JvmName("smoothPlaneCurve")
internal fun smoothCurve(controls: List<Vec2>, steps: Int): List<Vec2> {
    val numbers = FloatArray(controls.size * 2)
    controls.forEachIndexed { index, (x, y) ->
        numbers[index * 2] = x
        numbers[index * 2 + 1] = y
    }
    val points = smoothNumbers(numbers, 2, steps)
    return List(points.size / 2) { Vec2(points[it * 2], points[it * 2 + 1]) }
}

/** The same in space. */
@JvmName("smoothSpaceCurve")
internal fun smoothCurve(controls: List<Vec3>, steps: Int): List<Vec3> {
    val numbers = FloatArray(controls.size * 3)
    controls.forEachIndexed { index, (x, y, z) ->
        numbers[index * 3] = x
        numbers[index * 3 + 1] = y
        numbers[index * 3 + 2] = z
    }
    val points = smoothNumbers(numbers, 3, steps)
    return List(points.size / 3) { Vec3(points[it * 3], points[it * 3 + 1], points[it * 3 + 2]) }
}

/** The curve through points of [axes] numbers each, one point after another. */
private fun smoothNumbers(controls: FloatArray, axes: Int, steps: Int): FloatArray {
    val count = controls.size / axes
    // One more point beyond each end
    val numbers = FloatArray((count + 2) * axes)
    controls.copyInto(numbers, axes)
    for (axis in 0 until axes) {
        numbers[axis] = controls[axis] * 2 - controls[axes + axis]
        numbers[(count + 1) * axes + axis] =
            controls[(count - 1) * axes + axis] * 2 - controls[(count - 2) * axes + axis]
    }

    val points = FloatArray(((count - 1) * steps + 1) * axes)
    val knots = FloatArray(4)
    for (span in 0 until count - 1) {
        for (index in 0 until 3) {
            var square = 0f
            for (axis in 0 until axes) {
                val gap =
                    numbers[(span + index + 1) * axes + axis] -
                        numbers[(span + index) * axes + axis]
                square += gap * gap
            }
            knots[index + 1] = knots[index] + sqrt(max(sqrt(square), 1e-6f))
        }
        for (step in 0 until steps) {
            val time = knots[1] + (knots[2] - knots[1]) * step / steps

            fun blend(a: Float, b: Float, from: Int, to: Int) =
                a + (b - a) * ((time - knots[from]) / (knots[to] - knots[from]))

            for (axis in 0 until axes) {
                val start = span * axes + axis
                val a = blend(numbers[start], numbers[start + axes], 0, 1)
                val b = blend(numbers[start + axes], numbers[start + 2 * axes], 1, 2)
                val c = blend(numbers[start + 2 * axes], numbers[start + 3 * axes], 2, 3)
                points[(span * steps + step) * axes + axis] =
                    blend(blend(a, b, 0, 2), blend(b, c, 1, 3), 1, 2)
            }
        }
    }
    controls.copyInto(points, points.size - axes, controls.size - axes)
    return points
}
