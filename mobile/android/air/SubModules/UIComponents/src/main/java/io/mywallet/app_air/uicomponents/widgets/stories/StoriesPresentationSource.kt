package io.mywallet.app_air.uicomponents.widgets.stories

import android.animation.ValueAnimator
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.RectF
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.ShapeDrawable
import android.view.View
import android.view.animation.LinearInterpolator
import io.mywallet.app_air.uicomponents.extensions.asImage
import java.lang.ref.WeakReference

/** What the stories grow out of when they open and shrink back into when they close. */
class StoriesPresentationSource(
    view: View,
    /** In pixels. */
    val cornerRadius: Float,
    private val prepareForPresentation: () -> Unit = {},
    private val isValid: () -> Boolean = { true }
) {
    private val viewRef = WeakReference(view)
    private var snapshot: Bitmap? = null
    private var morphRef: WeakReference<StoriesMorphSource>? = null

    /** The source's parts, which turn into the stories' page part by part. */
    var morph: StoriesMorphSource?
        get() = morphRef?.get()
        set(value) {
            morphRef = value?.let(::WeakReference)
        }

    /** Pictures of the source's parts, taken with its snapshot and kept until it shows again. */
    internal var morphPictures: List<StoryMorphPicture>? = null
        private set

    /** The source's own width, in pixels, which its pictures are drawn at. */
    internal val width: Int get() = viewRef.get()?.width ?: 0
    internal var isHidden = false
        private set

    /** The source's frame in [container], or `null` when it is gone or off screen. */
    internal fun resolve(container: View): RectF? {
        val view = viewRef.get() ?: return null
        if (!isValid() || !view.isAttachedToWindow ||
            view.windowToken != container.windowToken ||
            view.width == 0 || view.height == 0
        ) {
            return null
        }
        if (!isHidden) prepareForPresentation()
        val frame = frameIn(view, container)
        if (!RectF.intersects(
                frame,
                RectF(0f, 0f, container.width.toFloat(), container.height.toFloat())
            )
        ) {
            return null
        }
        return frame
    }

    /**
     * The source's picture, taken with its parts' and kept until the source shows again. A source resized under the
     * stories, as a window changes its size, is pictured anew, its parts with it.
     */
    internal fun makeSnapshot(): Bitmap? {
        val view = viewRef.get() ?: return null
        snapshot?.takeIf { it.width == view.width && it.height == view.height }?.let { return it }
        morphPictures = morph?.morphPictures()
        return view.asImage().also { snapshot = it }
    }

    /** The color the screen shows behind the source: the first solid background around it. */
    internal fun findBackdropColor(): Int? = findSolidColors(null).firstOrNull()

    /**
     * The background color of the screen the source is on: the outermost solid background around
     * it inside [root].
     */
    internal fun findScreenColor(root: View): Int? = findSolidColors(root).lastOrNull()

    /**
     * Hides the source under the stories by its opacity alone, so it stays laid out and attached,
     * and nothing shows it again before [restore].
     */
    internal fun hide() {
        isHidden = true
        viewRef.get()?.alpha = 0f
    }

    /**
     * Shows the source again, once. Landing, it takes over in its place at [scale] times its size,
     * changing by [scaleVelocity] a second, and goes on to rest on [spring].
     */
    internal fun restore(
        scale: Float = 1f,
        scaleVelocity: Float = 0f,
        spring: StorySpring? = null
    ) {
        snapshot = null
        morphPictures = null
        if (!isHidden) return
        isHidden = false
        val view = viewRef.get() ?: return
        view.alpha = 1f
        if (spring != null) settle(view, scale, scaleVelocity, spring)
    }

    private fun settle(view: View, scale: Float, scaleVelocity: Float, spring: StorySpring) {
        val restingX = view.translationX
        val restingY = view.translationY
        // Scaled about its pivot, the view's centre moves by this much per unit of scale, which
        // keeps it on its place
        val pivotShiftX = view.width / 2f - view.pivotX
        val pivotShiftY = view.height / 2f - view.pivotY
        val scaleStart = (scale - 1).toDouble()
        val velocity = scaleVelocity.toDouble()

        // Places the view [time] seconds into its settling, or at rest for `null`
        fun place(time: Double?) {
            val scaleOffset = time?.let { spring.offset(it, scaleStart, velocity) } ?: 0.0
            val current = 1 + scaleOffset.toFloat()
            view.scaleX = current
            view.scaleY = current
            view.translationX = restingX + pivotShiftX * (1 - current)
            view.translationY = restingY + pivotShiftY * (1 - current)
        }
        place(0.0)
        val duration = spring.duration(scaleStart, velocity)
        ValueAnimator.ofFloat(0f, 1f).apply {
            this.duration = duration
            interpolator = LinearInterpolator()
            addUpdateListener {
                val fraction = it.animatedFraction
                place(if (fraction >= 1f) null else fraction * duration / 1000.0)
            }
            start()
        }
    }

    private fun frameIn(view: View, container: View): RectF {
        val viewLocation = IntArray(2).also(view::getLocationInWindow)
        val containerLocation = IntArray(2).also(container::getLocationInWindow)
        val left = (viewLocation[0] - containerLocation[0]).toFloat()
        val top = (viewLocation[1] - containerLocation[1]).toFloat()
        return RectF(left, top, left + view.width * view.scaleX, top + view.height * view.scaleY)
    }

    // The solid backgrounds around the source, the nearest first, inside [root] or all of them
    private fun findSolidColors(root: View?): List<Int> {
        val colors = mutableListOf<Int>()
        var parent = viewRef.get()?.parent
        while (parent is View && parent !== root) {
            solidColor(parent.background)?.let(colors::add)
            parent = parent.parent
        }
        return colors
    }

    private fun solidColor(drawable: Drawable?): Int? {
        val color = when (drawable) {
            is ColorDrawable -> drawable.color
            is ShapeDrawable -> drawable.paint.color
            is GradientDrawable -> drawable.color?.defaultColor
            else -> null
        }
        return color?.takeIf { Color.alpha(it) == OPAQUE }
    }

    private companion object {
        const val OPAQUE = 255
    }
}
