package io.mywallet.app_air.uicomponents.widgets.stories

import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min

// The window shrinks to 70 % as the finger goes down half the screen's height, and rounds its
// corners over the first 40 dp; near the screen's bottom it shrinks further, to 35 % at most
private const val DRAG_SHRUNK_SCALE = 0.7f
private const val DRAG_SHRINK_FRACTION = 0.5f
private const val DRAG_ROUNDING_DISTANCE = 40f
private const val DRAG_SMALLEST_SCALE = 0.35f

// Once shrunk, the window stays this many dp above the screen's bottom and from its sides, or
// half its room to a side where it has less; across, it slows as a rubber band does over the last
// 60 dp before a side at most, as on iOS
private const val DRAG_BOTTOM_INSET = 16f
private const val DRAG_SIDE_MARGIN = 16f
private const val DRAG_SIDE_RUBBER = 60f

// An offset short of a limit goes on as far as this part of the way to it, then slows
private const val BAND_FREE = 0.5f

/**
 * The window as a drag of the open stories leaves it, on a screen [screenWidth] by [screenHeight]
 * pixels, taken at ([downX], [downY]). The point it was taken by follows the finger across and
 * down while the window shrinks around it, and the window stays whole on the screen, once shrunk
 * 16 dp from its sides and bottom, as on iOS: it slows as a rubber band does near them, and near
 * the bottom shrinks further around the point rather than slide off.
 */
internal class StoryDrag(
    private val screenWidth: Float,
    private val screenHeight: Float,
    /** Pixels per dp. */
    private val density: Float,
    /** The radius its corners round to, in pixels. */
    private val cornerRadius: Float,
    private val downX: Float,
    private val downY: Float
) {
    /** Where the finger, [dx] across and [dy] down from where it went down, leaves the window. */
    fun measure(dx: Float, dy: Float): StoryWindow {
        val shrink = (dy / (screenHeight * DRAG_SHRINK_FRACTION)).coerceIn(0f, 1f)
        val bottom = screenHeight - DRAG_BOTTOM_INSET * density * shrink
        // Where the window was taken, as a part of its size, and the most of its height below
        val takenX = downX / screenWidth
        val takenY = downY / screenHeight
        val below = (1 - takenY) * screenHeight
        // The point goes down no further than where the window, shrunk the most, would end on the
        // bottom, and the window shrinks further once its part below the point would pass it
        val pointY = downY +
            bandOffset(dy, 0f, bottom - below * DRAG_SMALLEST_SCALE - downY)
        val fit = if (below > 0) (bottom - pointY) / below else 1f
        val scale = minOf(1 - (1 - DRAG_SHRUNK_SCALE) * shrink, fit)
            .coerceIn(DRAG_SMALLEST_SCALE, 1f)
        val width = screenWidth * scale
        val height = screenHeight * scale
        // Across, the window's middle follows the finger as far from the screen's as leaves it
        // 16 dp from the sides, or half its room to a side where it has less
        val room = (screenWidth - width) / 2
        val reachable = max(0f, room - min(DRAG_SIDE_MARGIN * density, room / 2))
        val offset = downX + dx - takenX * width + width / 2 - screenWidth / 2
        val rubber = min(DRAG_SIDE_RUBBER * density, reachable / 2)
        val held = rubberBand(abs(offset), reachable, rubber)
        val left = screenWidth / 2 + (if (offset < 0) -held else held) - width / 2
        val top = (pointY - takenY * height).coerceIn(0f, max(0f, bottom - height))
        return StoryWindow(
            left,
            top,
            width,
            height,
            cornerRadius * (dy / (DRAG_ROUNDING_DISTANCE * density)).coerceIn(0f, 1f),
            behind = 1 - shrink
        )
    }

    /**
     * The radius of the corners of a dragged window [scale] times the screen's size, which round as
     * the finger goes the first 40 dp down.
     */
    fun measureRadius(scale: Float): Float {
        val distance = (1 - scale) / (1 - DRAG_SHRUNK_SCALE) * screenHeight * DRAG_SHRINK_FRACTION
        return cornerRadius * (distance / (DRAG_ROUNDING_DISTANCE * density)).coerceIn(0f, 1f)
    }

    /**
     * How far the screen behind a dragged window [scale] times the screen's size has receded, from
     * 0 to 1: as much as the window is short of the 70 % it shrinks to.
     */
    fun measureBehind(scale: Float) = 1 - ((1 - scale) / (1 - DRAG_SHRUNK_SCALE)).coerceIn(0f, 1f)
}

/**
 * [offset] kept short of [lower] below 0 and of [upper] above it: the same at first, it slows more
 * and more on the way to either and never reaches it. No room on a side keeps it at 0 there.
 */
internal fun bandOffset(offset: Float, lower: Float, upper: Float): Float =
    if (offset >= 0) band(offset, upper) else -band(-offset, lower)

// [value] as a rubber band lets it near [limit]: as it is up to [range] short of it, then ever
// slower, never past it
private fun rubberBand(value: Float, limit: Float, range: Float): Float {
    if (range <= 0) return min(value, limit)
    val start = limit - range
    if (value <= start) return value
    return start + range * (1 - exp(-(value - start) / range))
}

private fun band(distance: Float, limit: Float): Float {
    if (limit <= 0) return 0f
    val free = limit * BAND_FREE
    if (distance <= free) return distance
    val rest = limit - free
    return min(limit, free + rest * (1 - exp(-(distance - free) / rest)))
}
