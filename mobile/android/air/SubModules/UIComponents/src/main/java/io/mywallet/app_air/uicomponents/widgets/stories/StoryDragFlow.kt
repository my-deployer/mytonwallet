package io.mywallet.app_air.uicomponents.widgets.stories

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.hypot
import kotlin.math.max

// The dragged window's corners follow their places on springs (response in s, damping ratio), the
// ones nearest the finger faster, stepped 240 times a second and a twentieth of a second at most
// a frame, as iOS has them
private const val DRAG_RESPONSE = 0.25
private const val DRAG_DAMPING = 0.86
private const val STEPS_PER_SECOND = 240.0
private const val MAX_FRAME_STEP = 1.0 / 20

// The corners rest within 0.5 dp of their places, slower than 5 dp/s
private const val REST_DISTANCE = 0.5f
private const val REST_SPEED = 5f

/**
 * The window's corners, x then y, clockwise from the top left, as a drag of the open stories moves
 * them. Each runs a spring of its own to its place on the window the drag measures, the ones
 * nearest the finger faster, so the window flows after the finger while it moves and settles as a
 * rectangle once it rests, as iOS has it. [density] is pixels per dp.
 */
internal class StoryDragFlow(start: FloatArray, private val density: Float) {
    val corners = start.copyOf()
    private val velocities = FloatArray(8)
    private val goals = start.copyOf()
    private var fingerX = (start[0] + start[2] + start[4] + start[6]) / 4
    private var fingerY = (start[1] + start[3] + start[5] + start[7]) / 4

    /** The corners head for [goal], led by the ones nearest the finger at ([x], [y]). */
    fun follow(goal: FloatArray, x: Float, y: Float) {
        goal.copyInto(goals)
        fingerX = x
        fingerY = y
    }

    /**
     * The corners head back to [goal], the window's middle going on at [speedX], [speedY] pixels a
     * second, each corner around it at its own speed.
     */
    fun springBack(goal: FloatArray, speedX: Float, speedY: Float) {
        val middleX = measureMiddleSpeed(0)
        val middleY = measureMiddleSpeed(1)
        for (corner in 0 until 4) {
            velocities[2 * corner] += speedX - middleX
            velocities[2 * corner + 1] += speedY - middleY
        }
        goal.copyInto(goals)
    }

    /** How fast the window's middle moves on [axis], 0 for x, in pixels a second. */
    fun measureMiddleSpeed(axis: Int) =
        (velocities[axis] + velocities[axis + 2] + velocities[axis + 4] + velocities[axis + 6]) / 4

    /** Puts every corner on its place at rest. */
    fun settle() {
        goals.copyInto(corners)
        velocities.fill(0f)
    }

    /** Moves the corners on by [interval] seconds, and tells whether they rest on their places. */
    fun step(interval: Double): Boolean {
        val time = interval.coerceIn(0.0, MAX_FRAME_STEP)
        val centerX = (corners[0] + corners[2] + corners[4] + corners[6]) / 4
        val centerY = (corners[1] + corners[3] + corners[5] + corners[7]) / 4
        val length = hypot(fingerX - centerX, fingerY - centerY)
        val towardX = if (length > 1) ((fingerX - centerX) / length).toDouble() else 0.0
        val towardY = if (length > 1) ((fingerY - centerY) / length).toDouble() else 0.0
        val steps = max(1, ceil(time * STEPS_PER_SECOND).toInt())
        val step = (time / steps).toFloat()
        var isResting = true
        for (corner in 0 until 4) {
            val lead = cornerDirection(corner, towardX, towardY)
            val omega = (2 * PI / (DRAG_RESPONSE * (1 - CORNER_LEAD * lead))).toFloat()
            for (axis in 0..1) {
                val index = 2 * corner + axis
                var position = corners[index]
                var velocity = velocities[index]
                repeat(steps) {
                    val acceleration = omega * omega * (goals[index] - position) -
                        2 * DRAG_DAMPING.toFloat() * omega * velocity
                    velocity += acceleration * step
                    position += velocity * step
                }
                corners[index] = position
                velocities[index] = velocity
                isResting = isResting &&
                    abs(goals[index] - position) < REST_DISTANCE * density &&
                    abs(velocity) < REST_SPEED * density
            }
        }
        return isResting
    }
}

/** How wide the quad on [corners] is on average, its top and bottom edges. */
internal fun measureQuadWidth(corners: FloatArray) = (
    hypot(corners[2] - corners[0], corners[3] - corners[1]) +
        hypot(corners[4] - corners[6], corners[5] - corners[7])
    ) / 2
