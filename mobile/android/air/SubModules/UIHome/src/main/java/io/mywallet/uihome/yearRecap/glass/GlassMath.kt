package io.mywallet.uihome.yearRecap.glass

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

internal const val PI_F = PI.toFloat()

internal data class Vec2(val x: Float, val y: Float) {
    operator fun plus(other: Vec2) = Vec2(x + other.x, y + other.y)
    operator fun plus(value: Float) = Vec2(x + value, y + value)
    operator fun minus(other: Vec2) = Vec2(x - other.x, y - other.y)
    operator fun minus(value: Float) = Vec2(x - value, y - value)
    operator fun times(factor: Float) = Vec2(x * factor, y * factor)
    operator fun times(other: Vec2) = Vec2(x * other.x, y * other.y)
    operator fun div(divisor: Float) = Vec2(x / divisor, y / divisor)
    operator fun div(other: Vec2) = Vec2(x / other.x, y / other.y)
    operator fun unaryMinus() = Vec2(-x, -y)

    companion object {
        val ZERO = Vec2(0f, 0f)
    }
}

internal data class Vec3(val x: Float, val y: Float, val z: Float) {
    constructor(plane: Vec2, z: Float) : this(plane.x, plane.y, z)

    val xy get() = Vec2(x, y)

    operator fun plus(other: Vec3) = Vec3(x + other.x, y + other.y, z + other.z)
    operator fun minus(other: Vec3) = Vec3(x - other.x, y - other.y, z - other.z)
    operator fun times(factor: Float) = Vec3(x * factor, y * factor, z * factor)
    operator fun times(other: Vec3) = Vec3(x * other.x, y * other.y, z * other.z)
    operator fun div(divisor: Float) = Vec3(x / divisor, y / divisor, z / divisor)
    operator fun div(other: Vec3) = Vec3(x / other.x, y / other.y, z / other.z)
    operator fun unaryMinus() = Vec3(-x, -y, -z)

    companion object {
        val ZERO = Vec3(0f, 0f, 0f)
        val ONE = Vec3(1f, 1f, 1f)
        val RIGHT = Vec3(1f, 0f, 0f)
        val UP = Vec3(0f, 1f, 0f)

        /** Toward the viewer. */
        val FRONT = Vec3(0f, 0f, 1f)
    }
}

internal operator fun Float.times(vector: Vec2) = vector * this
internal operator fun Float.times(vector: Vec3) = vector * this

internal fun dot(a: Vec2, b: Vec2) = a.x * b.x + a.y * b.y
internal fun dot(a: Vec3, b: Vec3) = a.x * b.x + a.y * b.y + a.z * b.z
internal fun cross(a: Vec3, b: Vec3) = Vec3(
    a.y * b.z - a.z * b.y,
    a.z * b.x - a.x * b.z,
    a.x * b.y - a.y * b.x
)

internal fun lengthSquared(vector: Vec2) = dot(vector, vector)
internal fun lengthSquared(vector: Vec3) = dot(vector, vector)
internal fun length(vector: Vec2) = sqrt(dot(vector, vector))
internal fun length(vector: Vec3) = sqrt(dot(vector, vector))
internal fun distance(a: Vec2, b: Vec2) = length(a - b)
internal fun distance(a: Vec3, b: Vec3) = length(a - b)
internal fun normalize(vector: Vec2) = vector / length(vector)
internal fun normalize(vector: Vec3) = vector / length(vector)

internal fun mix(a: Float, b: Float, share: Float) = a + (b - a) * share
internal fun mix(a: Double, b: Double, share: Double) = a + (b - a) * share
internal fun mix(a: Vec2, b: Vec2, share: Float) = a + (b - a) * share
internal fun mix(a: Vec3, b: Vec3, share: Float) = a + (b - a) * share

internal fun clamp(value: Float, low: Float, high: Float) = min(high, max(low, value))

internal fun smoothstep(from: Float, to: Float, value: Float): Float {
    val share = clamp((value - from) / (to - from), 0f, 1f)
    return share * share * (3 - 2 * share)
}

/** What is left of [value] after the nearest multiple of [period]. */
internal fun remainder(value: Float, period: Float) =
    Math.IEEEremainder(value.toDouble(), period.toDouble()).toFloat()

/** A rotation: the vector part and then the real one. */
internal data class Quat(val x: Float, val y: Float, val z: Float, val w: Float) {
    val inverse get() = Quat(-x, -y, -z, w)

    /** Turns by [other] and then by this. */
    operator fun times(other: Quat) = Quat(
        w * other.x + x * other.w + y * other.z - z * other.y,
        w * other.y - x * other.z + y * other.w + z * other.x,
        w * other.z + x * other.y - y * other.x + z * other.w,
        w * other.w - x * other.x - y * other.y - z * other.z
    )

    fun act(point: Vec3): Vec3 {
        val turnedX = 2 * (y * point.z - z * point.y)
        val turnedY = 2 * (z * point.x - x * point.z)
        val turnedZ = 2 * (x * point.y - y * point.x)
        return Vec3(
            point.x + w * turnedX + y * turnedZ - z * turnedY,
            point.y + w * turnedY + z * turnedX - x * turnedZ,
            point.z + w * turnedZ + x * turnedY - y * turnedX
        )
    }

    companion object {
        val IDENTITY = Quat(0f, 0f, 0f, 1f)

        /** [angle] is in radians and [axis] has a length of 1. */
        fun around(axis: Vec3, angle: Float): Quat {
            val sine = sin(angle / 2)
            return Quat(axis.x * sine, axis.y * sine, axis.z * sine, cos(angle / 2))
        }

        /** The shortest turn from one way to another, both of length 1 and not opposite. */
        fun between(from: Vec3, to: Vec3): Quat {
            val axis = cross(from, to)
            val real = 1 + dot(from, to)
            val length = sqrt(dot(axis, axis) + real * real)
            return Quat(axis.x / length, axis.y / length, axis.z / length, real / length)
        }

        /** From [a] to [b] on the shorter way. */
        fun mix(a: Quat, b: Quat, share: Float): Quat {
            val product = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w
            val side = if (product < 0) -1f else 1f
            val angle = kotlin.math.acos(min(1f, side * product))
            val sine = sin(angle)
            val from = if (sine < 1e-5f) 1 - share else sin((1 - share) * angle) / sine
            val to = side * if (sine < 1e-5f) share else sin(share * angle) / sine
            return Quat(
                a.x * from + b.x * to,
                a.y * from + b.y * to,
                a.z * from + b.z * to,
                a.w * from + b.w * to
            )
        }
    }
}

/** Where a thing stands, how it is turned and how large it is. */
internal data class GlassPose(val position: Vec3, val rotation: Quat, val scale: Float) {
    /**
     * Angles in degrees: [yaw] turns the right side away, [pitch] tips the top toward the viewer, [roll] turns
     * counter-clockwise on the screen.
     */
    constructor(
        position: Vec3 = Vec3.ZERO,
        yaw: Float = 0f,
        pitch: Float = 0f,
        roll: Float = 0f,
        scale: Float = 1f
    ) : this(
        position,
        Quat.around(Vec3.FRONT, roll * RADIANS) * Quat.around(Vec3.RIGHT, pitch * RADIANS) *
            Quat.around(Vec3.UP, yaw * RADIANS),
        scale
    )

    /** A pose given in this one's own space, moved into the space this one is in. */
    fun placing(pose: GlassPose) =
        GlassPose(point(pose.position), rotation * pose.rotation, scale * pose.scale)

    fun point(local: Vec3) = position + rotation.act(local * scale)

    /** Writes the matrix down column by column. */
    fun writeMatrix(target: FloatArray, offset: Int) {
        val (x, y, z, w) = rotation
        target[offset] = scale * (1 - 2 * (y * y + z * z))
        target[offset + 1] = scale * 2 * (x * y + z * w)
        target[offset + 2] = scale * 2 * (x * z - y * w)
        target[offset + 3] = 0f
        target[offset + 4] = scale * 2 * (x * y - z * w)
        target[offset + 5] = scale * (1 - 2 * (x * x + z * z))
        target[offset + 6] = scale * 2 * (y * z + x * w)
        target[offset + 7] = 0f
        target[offset + 8] = scale * 2 * (x * z + y * w)
        target[offset + 9] = scale * 2 * (y * z - x * w)
        target[offset + 10] = scale * (1 - 2 * (x * x + y * y))
        target[offset + 11] = 0f
        target[offset + 12] = position.x
        target[offset + 13] = position.y
        target[offset + 14] = position.z
        target[offset + 15] = 1f
    }

    private companion object {
        const val RADIANS = PI_F / 180
    }
}
