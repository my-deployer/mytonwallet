package io.mywallet.app_air.uicomponents.widgets.stories

import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import io.mywallet.app_air.uicomponents.base.WNavigationController
import kotlin.math.max
import kotlin.math.min

private const val DEFAULT_DURATION = 10.0

class StoryPage(
    val id: String,
    /** Empty where the picture says it all. */
    val title: String,
    /** Empty where the title says it all. */
    val body: String,
    val buttonTitle: String? = null,
    duration: Double = DEFAULT_DURATION,
    /** The page's picture; without one the page shows the stories' background. */
    val makeScene: ((Context) -> StorySceneView)? = null,
    /**
     * Makes the screen the page's button opens over the stories, in place of moving them on. The stories wait under it.
     */
    val makeActionScreen: (() -> WNavigationController?)? = null,
    /** Stands after the button's title and takes its color. */
    val makeButtonIcon: ((Context) -> Drawable?)? = null,
    val buttonStyle: ButtonStyle = ButtonStyle.Pale,
    /**
     * Sets the title as a caption to a large number in the picture: a little smaller and paler, with lines of about equal
     * lengths.
     */
    val isTitleCaption: Boolean = false,
    /** Makes the typeface of the page's title and body of a weight, in place of the app's. It has all their letters. */
    val makeTypeface: ((weight: Int) -> Typeface)? = null
) {
    /** What the page's button is made of. */
    sealed interface ButtonStyle {
        /** White under a dark title. */
        data object Pale : ButtonStyle

        /** See-through under a white title. */
        data object Clear : ButtonStyle

        /** A color under a white title. */
        data class Filled(val color: Int) : ButtonStyle
    }

    /** Seconds. */
    val duration: Double = if (duration.isFinite() && duration > 0) duration else DEFAULT_DURATION
}

/** Unless the stories [turnsByTime], the pages wait for the person, and the last one stays until the stories are closed. */
internal class StoryPlaybackState(pages: List<StoryPage>, private val turnsByTime: Boolean = true) {
    /**
     * [HIDDEN]: the stories have not started to open. [INTERACTION]: the user holds one of the
     * page's picture's controls, until they let go. [ACTION_SCREEN]: the screen of the page's button
     * is open over the stories.
     */
    enum class PauseReason {
        HIDDEN,
        BACKGROUND,
        TOUCH,
        SCROLLING,
        ACCESSIBILITY,
        DISMISSAL,
        INTERACTION,
        MORPH,
        ACTION_SCREEN
    }
    enum class Change { NONE, PAGE, COMPLETED }

    private val durations = pages.map { it.duration }
    var index = 0
        private set
    var elapsed = 0.0
        private set
    var isCompleted = false
        private set
    private val pauseReasons = mutableSetOf(PauseReason.HIDDEN)

    val isPaused: Boolean
        get() = pauseReasons.isNotEmpty() || isCompleted || durations.isEmpty()

    val progress: Float
        get() = durations.getOrNull(index)?.let {
            if (turnsByTime) min(1.0, elapsed / it).toFloat() else 1f
        }
            ?: 0f

    fun isPaused(reason: PauseReason) = reason in pauseReasons

    fun setPaused(paused: Boolean, reason: PauseReason) {
        if (paused) pauseReasons.add(reason) else pauseReasons.remove(reason)
    }

    /** Moves to [elapsed] seconds into the page at [index], both kept within the stories. */
    fun jump(index: Int, elapsed: Double) {
        if (isCompleted || durations.isEmpty()) return
        this.index = index.coerceIn(durations.indices)
        this.elapsed = if (elapsed.isFinite()) {
            elapsed.coerceIn(0.0, durations[this.index])
        } else {
            0.0
        }
    }

    fun advance(interval: Double): Change {
        if (isPaused || !interval.isFinite() || interval <= 0) return Change.NONE
        elapsed += interval
        if (!turnsByTime) return Change.NONE
        elapsed = min(durations[index], elapsed)
        return if (progress >= 1f) next() else Change.NONE
    }

    fun next(): Change {
        if (isCompleted || durations.isEmpty()) return Change.NONE
        if (index + 1 >= durations.size) {
            if (!turnsByTime) return Change.NONE
            elapsed = durations[index]
            isCompleted = true
            return Change.COMPLETED
        }
        index += 1
        elapsed = 0.0
        return Change.PAGE
    }

    fun previous(): Change {
        if (isCompleted || durations.isEmpty()) return Change.NONE
        index = max(0, index - 1)
        elapsed = 0.0
        return Change.PAGE
    }
}
