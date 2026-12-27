package io.mywallet.app_air.uicomponents.widgets.stories

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RectF
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

// A source drawn of parts turns into the stories' page part by part as the window flies, and back.
// The source's background fills the window and fades into the story's. Each part goes on the
// screen, on a straight way however the window moves and tilts around it, to the place and the
// size of the story's part of the same name, only ever forward along the window's way:
// - a text changes its font size and gives way to the story's text, which comes in once it has
//   gone;
// - the close button crossfades into the story's;
// - the card stays whole as it goes, growing into the story's card. Once the window has opened, it
//   gives way to the story's card, which on the way back turns into it.
// Parts without a counterpart go along with the nearest part that has one and fade out first.

// Along the way from the source to the story, the source's texts go out first and the story's
// content comes in after them. The parts without a counterpart go out before both, and the
// background fades over most of the way. Closing, the source's card keeps the story's card's size
// over the start of the way.
private const val SOURCE_TEXT_FADE_START = 0.05f
private const val SOURCE_TEXT_FADE_END = 0.42f
private const val STORY_CONTENT_FADE_START = 0.42f
private const val STORY_CONTENT_FADE_END = 0.8f
private const val UNMATCHED_FADE_END = 0.3f
private const val BACKGROUND_FADE_START = 0.1f
private const val BACKGROUND_FADE_END = 0.9f
private const val CARD_HANDOVER_START = 0.94f

// Closing, the source's card comes over the story's over this part of the way, both in one shape,
// so the story's card, however it has moved on, turns into the source's
private const val CARD_CROSSFADE_START = 0.45f
private const val CARD_CROSSFADE_END = 0.95f

/** A part of a source drawn of parts, and of the stories' page that it turns into. */
enum class StoryPartName {
    BACKGROUND,
    PATTERN,
    CARD,
    TITLE,
    BODY,
    BUTTON,
    CLOSE;

    internal val kind: Kind?
        get() = when (this) {
            CARD -> Kind.CARD
            TITLE, BODY -> Kind.TEXT
            CLOSE -> Kind.ICON
            BACKGROUND, PATTERN, BUTTON -> null
        }

    internal enum class Kind { CARD, TEXT, ICON }
}

/**
 * A picture of one of the source's parts as the source shows it: what shows of it, a text's lines
 * alone, in the source's own pixels, and a text's font size in pixels.
 */
class StoryMorphPicture(
    val name: StoryPartName,
    val frame: RectF,
    val bitmap: Bitmap,
    val fontSize: Float? = null
)

/** A copy of the source's card that grows into the story's card. */
interface StoryMorphCard {
    /** Where the card stands in the source's own pixels, beyond the source's edges too. */
    val frame: RectF

    /**
     * Lays the card out [share] of the way grown into the story's card, [width] x [height] in its
     * own pixels, and gives its size then, width then height, in its own pixels.
     */
    fun grow(share: Float, width: Float, height: Float): FloatArray

    /**
     * As [grow], with the story drawing its card at [unitScale] of its own pixels to a unit of its
     * design, which the card comes to draw its details at too; 0 where the story doesn't say.
     */
    fun grow(share: Float, width: Float, height: Float, unitScale: Float): FloatArray =
        grow(share, width, height)

    /** Draws the card as last grown, from its top left corner, in its own pixels. */
    fun draw(canvas: Canvas)

    /**
     * Shows or hides the card's shadow. It casts one only while the story's card doesn't show,
     * which casts its own, so the two never darken what is around them together.
     */
    fun showShadow(isShown: Boolean) {}
}

/** A source drawn of parts, which the stories' page takes apart and builds again. */
interface StoriesMorphSource {
    /** Pictures of the source's parts but its card, as they show now. */
    fun morphPictures(): List<StoryMorphPicture>

    /** A copy of the source's card as it shows, which grows into the story's card. */
    fun makeMorphCard(): StoryMorphCard?
}

/** What shows of the text, its lines alone, in the view's own pixels. */
fun TextView.storyTextRect(): RectF {
    val layout = layout ?: return RectF(0f, 0f, width.toFloat(), height.toFloat())
    var left = Float.MAX_VALUE
    var right = -Float.MAX_VALUE
    for (line in 0 until layout.lineCount) {
        left = min(left, layout.getLineLeft(line))
        right = max(right, layout.getLineRight(line))
    }
    if (layout.lineCount == 0) return RectF(0f, 0f, width.toFloat(), height.toFloat())
    val x = totalPaddingLeft.toFloat() - scrollX
    val y = extendedPaddingTop.toFloat() - scrollY
    return RectF(
        x + left,
        y + layout.getLineTop(0),
        x + right,
        y + layout.getLineBottom(layout.lineCount - 1)
    )
}

/** The source's parts and their counterparts in the story, which a window carries between them. */
internal class StoryMorph(
    pictures: List<StoryMorphPicture>,
    private val card: StoryMorphCard?,
    /** The source's own width, in pixels. */
    private val sourceWidth: Float,
    targets: Map<StoryPartName, Target>
) {
    /** A part of the story that a source's part turns into, as it stands in the story at rest. */
    class Target(
        /** What shows of it, in the story's own pixels. */
        val rect: RectF,
        val fontSize: Float? = null,
        /** The view the part is, which the morph moves and scales about its middle. */
        val view: View? = null,
        /** Where the view's middle stands in the story, at rest. */
        val viewCenterX: Float = rect.centerX(),
        val viewCenterY: Float = rect.centerY(),
        /**
         * Draws a part the story draws itself standing at a rect of the story, at an opacity, or
         * at its own place for `null`.
         */
        val move: ((RectF?, Float) -> Unit)? = null,
        /**
         * The views between [view] and the story that cut what they hold off at their edges, as
         * the copy's scroll view does, which let it out while it moves.
         */
        val clippingParents: List<ViewGroup> = emptyList(),
        /**
         * Whether it looks as its counterpart in the source does, so the source's part can cover
         * it at once rather than turn into it.
         */
        val isLikeSource: Boolean = true,
        /**
         * How many of the story's pixels a unit of the card's design takes, which a source's card
         * draws its details at as it turns into it; 0 where the story doesn't say.
         */
        val unitScale: Float = 0f
    )

    private class Part(
        val name: StoryPartName,
        val bitmap: Bitmap?,
        /** What shows of it in the source's own pixels. */
        val from: RectF,
        val fontSize: Float?,
        val target: Target?
    ) {
        /** The part with a counterpart that a part without one goes along with. */
        var leader: Part? = null

        /** Where the story's part stood on the screen as the window started closing. */
        var closingFrom: RectF? = null

        /** Where the part stands on the screen now and stood in the source, and its growth. */
        var isPlaced = false
        var centerX = 0f
        var centerY = 0f
        var sourceCenterX = 0f
        var sourceCenterY = 0f
        var growth = 1f

        /** How the source's picture of it is drawn in the story's own pixels, and how much. */
        val matrix = Matrix()
        var alpha = 1f
    }

    private val background = pictures.firstOrNull { it.name == StoryPartName.BACKGROUND }
    private val cardSize = card?.grow(0f, 0f, 0f)?.copyOf() ?: FloatArray(2)
    private var cardOwnWidth = cardSize[0]
    private var cardOwnHeight = cardSize[1]
    private val parts: List<Part>

    // The views that cut the story's parts off at rest, which let them out until the parts are
    // back in place
    private val unclipped: List<ViewGroup>
    private val backgroundRect = RectF()
    private var backgroundAlpha = 1f
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val point = FloatArray(2)
    private val inverse = Matrix()
    private val storyRect = RectF()
    private val sourceRectOfPart = RectF()
    private val storyRectOfPart = RectF()
    private val moved = RectF()

    // The way the window goes now and how far the parts have gone along it, which they never go
    // back on
    private var isOpeningLeg: Boolean? = null
    private var legProgress = 0f

    // A close has turned the open back on its way, so the parts go back the way they came, the
    // source's card all along
    private var isTurnedBack = false

    /** The window has opened, and the source's card gives way to the story's. */
    var hasLanded = false
        private set

    /** How much of the source's picture shows as it gives way to the story once open. */
    var leavingAlpha = 1f

    init {
        val list = pictures.filter { it.name != StoryPartName.BACKGROUND }.map {
            val target = if (it.name.kind != null) targets[it.name] else null
            Part(it.name, it.bitmap, RectF(it.frame), it.fontSize, target)
        }.toMutableList()
        card?.let {
            list +=
                Part(StoryPartName.CARD, null, RectF(it.frame), null, targets[StoryPartName.CARD])
        }
        // The texts go over the card on their ways
        val order = listOf(
            StoryPartName.PATTERN,
            StoryPartName.CARD,
            StoryPartName.BUTTON,
            StoryPartName.CLOSE,
            StoryPartName.TITLE,
            StoryPartName.BODY
        )
        parts = list.sortedBy { order.indexOf(it.name) }
        val matched = parts.filter { it.target != null }
        for (part in parts) {
            if (part.target == null) part.leader = nearest(part, matched)
        }
        unclipped = parts.flatMap { it.target?.clippingParents.orEmpty() }.distinct()
        for (parent in unclipped) parent.clipChildren = false
    }

    /**
     * Places the morph [progress] along the way, from 0 at the source to 1 open, with the source
     * at [sourceRect] on the screen and the story at rest at [restFrame], [storyWidth] wide, in a
     * window that shows [visible] of the story's own pixels, which [toScreen] carries onto the
     * screen. Returns how much of the story's content shows.
     */
    fun apply(
        progress: Double,
        isOpening: Boolean,
        sourceRect: RectF,
        restFrame: RectF,
        storyWidth: Float,
        visible: RectF,
        toScreen: Matrix
    ): Float {
        toScreen.invert(inverse)
        val t = progress.toFloat().coerceIn(0f, 1f)
        if (isOpeningLeg != isOpening) {
            // Only an open cut short turns back; a window that has opened closes from where the
            // story's parts stand
            isTurnedBack = !isOpening && isOpeningLeg == true && legProgress < 1f && !hasLanded
            isOpeningLeg = isOpening
            legProgress = t
            if (isTurnedBack) {
                for (part in parts) part.closingFrom = null
            } else if (!isOpening) {
                // Closing from wherever the story's parts stand, as a drag left them
                for (part in parts) {
                    val target = part.target ?: continue
                    val rect = target.rect
                    val scale = localScale(toScreen, rect.centerX(), rect.centerY())[2]
                    map(toScreen, rect.centerX(), rect.centerY())
                    part.closingFrom = RectF(
                        point[0] - rect.width() * scale / 2,
                        point[1] - rect.height() * scale / 2,
                        point[0] + rect.width() * scale / 2,
                        point[1] + rect.height() * scale / 2
                    )
                }
            }
        }
        legProgress = if (isOpening) max(legProgress, t) else min(legProgress, t)
        val way = legProgress
        val contentShare = smoothStep(STORY_CONTENT_FADE_START, STORY_CONTENT_FADE_END, way)
        backgroundAlpha = 1 - smoothStep(BACKGROUND_FADE_START, BACKGROUND_FADE_END, t)
        backgroundRect.set(visible)
        val sourceScale = sourceRect.width() / max(1f, sourceWidth)
        val restScale = restFrame.width() / max(1f, storyWidth)

        for (part in parts) {
            val target = part.target ?: continue
            val kind = part.name.kind ?: continue
            sourceRectOfPart.set(
                sourceRect.left + part.from.left * sourceScale,
                sourceRect.top + part.from.top * sourceScale,
                sourceRect.left + part.from.right * sourceScale,
                sourceRect.top + part.from.bottom * sourceScale
            )
            val closingFrom = part.closingFrom
            if (!isOpening && closingFrom != null) {
                storyRectOfPart.set(closingFrom)
            } else {
                storyRectOfPart.set(
                    restFrame.left + target.rect.left * restScale,
                    restFrame.top + target.rect.top * restScale,
                    restFrame.left + target.rect.right * restScale,
                    restFrame.top + target.rect.bottom * restScale
                )
            }
            var centerX = lerp(sourceRectOfPart.centerX(), storyRectOfPart.centerX(), way)
            var centerY = lerp(sourceRectOfPart.centerY(), storyRectOfPart.centerY(), way)
            if (part.name == StoryPartName.CLOSE) {
                placeInCorner(sourceRect, target.rect, storyWidth, way, visible, toScreen)
                centerX = point[0]
                centerY = point[1]
            }
            part.sourceCenterX = sourceRectOfPart.centerX()
            part.sourceCenterY = sourceRectOfPart.centerY()
            part.centerX = centerX
            part.centerY = centerY
            part.isPlaced = true
            when (kind) {
                StoryPartName.Kind.CARD -> {
                    val card = card ?: continue
                    // Screen pixels to the card's own pixel, the card's middle, and how far it has
                    // grown, its own size growing with it: opening, the source's card covers the
                    // story's, which looks as it does, at the story's card's size, and gives way to
                    // it once the window has opened. Closing, or opening into a card unlike it, the
                    // story's card turns into the source's: both take one shape all the way, and the
                    // source's comes over the story's over much of the way, as the story's card has
                    // moved on from how the source's looks
                    val sourceUnit = sourceRectOfPart.width() / max(1f, cardSize[0])
                    val storyUnit = storyRectOfPart.width() / max(1f, target.rect.width())
                    val unit = lerp(sourceUnit, storyUnit, way)
                    val growth = if (isOpening || isTurnedBack) {
                        way
                    } else {
                        min(1f, way / CARD_HANDOVER_START)
                    }
                    val own = card.grow(
                        growth,
                        target.rect.width(),
                        target.rect.height(),
                        target.unitScale
                    )
                    cardOwnWidth = own[0]
                    cardOwnHeight = own[1]
                    // A story's card unlike the source's turns into it: both take one shape all
                    // the way, and the source's comes over the story's over much of the way
                    val handover = smoothStep(CARD_CROSSFADE_START, CARD_CROSSFADE_END, way)
                    val alongOpen = isOpening || isTurnedBack
                    val copyShare = if (alongOpen) 1f else 1 - handover
                    if (alongOpen && target.isLikeSource) {
                        placeStory(target, centerX, centerY, target.rect.width() * unit, toScreen)
                    } else {
                        placeStory(
                            target,
                            centerX,
                            centerY,
                            cardOwnWidth * unit,
                            toScreen,
                            cardOwnHeight * unit
                        )
                    }
                    val storyAlpha = if (if (alongOpen) !hasLanded else copyShare >= 1f) 0f else 1f
                    target.move?.invoke(moved, storyAlpha)
                    card.showShadow(storyAlpha == 0f)
                    placePicture(
                        part,
                        cardOwnWidth,
                        cardOwnHeight,
                        centerX,
                        centerY,
                        cardOwnWidth * unit,
                        toScreen
                    )
                    part.alpha = copyShare
                    part.growth = unit / max(0.0001f, sourceUnit)
                }

                StoryPartName.Kind.TEXT, StoryPartName.Kind.ICON -> {
                    // A text goes from the source's font size to the story's, which the source's
                    // text keeps, and the close button from the source's size to the story's
                    val from = part.fontSize
                    val to = target.fontSize
                    val isText = kind == StoryPartName.Kind.TEXT
                    val sourceToStory = if (isText && from != null && to != null) {
                        val sourceFont =
                            from * sourceRectOfPart.width() / max(1f, part.from.width())
                        val storyFont = to * storyRectOfPart.width() / max(1f, target.rect.width())
                        sourceFont / max(0.0001f, storyFont)
                    } else {
                        sourceRectOfPart.width() / max(1f, storyRectOfPart.width())
                    }
                    val storyScale = lerp(sourceToStory, 1f, way)
                    val width = storyRectOfPart.width() * storyScale
                    placeStory(target, centerX, centerY, width, toScreen)
                    target.move?.invoke(moved, 1f)
                    val copyWidth = if (isText) {
                        sourceRectOfPart.width() * storyScale / max(0.0001f, sourceToStory)
                    } else {
                        width
                    }
                    placePicture(
                        part,
                        part.from.width(),
                        part.from.height(),
                        centerX,
                        centerY,
                        copyWidth,
                        toScreen
                    )
                    part.alpha = if (isText) {
                        1 - smoothStep(SOURCE_TEXT_FADE_START, SOURCE_TEXT_FADE_END, way)
                    } else {
                        1 - contentShare
                    }
                    part.growth = storyScale / max(0.0001f, sourceToStory)
                }
            }
        }

        // The parts without a counterpart keep their places against the nearest one that has one
        for (part in parts) {
            if (part.target != null) continue
            val sourceCenterX = sourceRect.left + part.from.centerX() * sourceScale
            val sourceCenterY = sourceRect.top + part.from.centerY() * sourceScale
            val lead = part.leader?.takeIf { it.isPlaced }
            val growth = lead?.growth ?: 1f
            val centerX =
                lead?.let { it.centerX + (sourceCenterX - it.sourceCenterX) * growth }
                    ?: sourceCenterX
            val centerY =
                lead?.let { it.centerY + (sourceCenterY - it.sourceCenterY) * growth }
                    ?: sourceCenterY
            placePicture(
                part,
                part.from.width(),
                part.from.height(),
                centerX,
                centerY,
                part.from.width() * sourceScale * growth,
                toScreen
            )
            part.isPlaced = true
            part.alpha = 1 - smoothStep(0f, UNMATCHED_FADE_END, way)
        }
        return contentShare
    }

    /** Draws the source's picture as placed, in the story's own pixels. */
    fun draw(canvas: Canvas) {
        background?.let {
            paint.alpha = toAlpha(backgroundAlpha * leavingAlpha)
            if (paint.alpha > 0) canvas.drawBitmap(it.bitmap, null, backgroundRect, paint)
        }
        for (part in parts) {
            val alpha = toAlpha(part.alpha * leavingAlpha)
            if (alpha <= 0 || !part.isPlaced) continue
            val bitmap = part.bitmap
            canvas.save()
            canvas.concat(part.matrix)
            if (bitmap != null) {
                paint.alpha = alpha
                canvas.drawBitmap(bitmap, 0f, 0f, paint)
            } else {
                val layer = if (alpha < OPAQUE) {
                    canvas.saveLayerAlpha(0f, 0f, cardOwnWidth, cardOwnHeight, alpha)
                } else {
                    canvas.save()
                }
                card?.draw(canvas)
                canvas.restoreToCount(layer)
            }
            canvas.restore()
        }
    }

    /** Gives the story's parts their own places and looks back. */
    fun releaseStoryParts() {
        for (part in parts) {
            val target = part.target ?: continue
            target.view?.apply {
                translationX = 0f
                translationY = 0f
                scaleX = 1f
                scaleY = 1f
            }
            target.move?.invoke(null, 1f)
        }
        for (parent in unclipped) parent.clipChildren = true
    }

    /** The window has opened: the parts stand where the story's do, which take over. */
    fun land() {
        hasLanded = true
        releaseStoryParts()
        // The story's card shows under the copy now, its own shadow and all
        card?.showShadow(false)
    }

    // Draws the part's picture, [width] by [height] of its own, so that it shows [screenWidth]
    // wide on the screen in its own proportions, its middle at ([centerX], [centerY]) on the
    // screen. The window stretches what it carries unevenly, which the picture's scale undoes
    // across and down, so that only its slant stays.
    private fun placePicture(
        part: Part,
        width: Float,
        height: Float,
        centerX: Float,
        centerY: Float,
        screenWidth: Float,
        toScreen: Matrix
    ) {
        if (width <= 0 || height <= 0) return
        mapInverse(centerX, centerY)
        val atX = point[0]
        val atY = point[1]
        val local = localScale(toScreen, atX, atY)
        val scaleX = screenWidth / local[0] / width
        val scaleY = screenWidth * height / width / local[1] / height
        part.matrix.setTranslate(-width / 2, -height / 2)
        part.matrix.postScale(scaleX, scaleY)
        part.matrix.postTranslate(atX, atY)
    }

    // Moves and scales the story's part so that what shows of it stands as [placePicture] would
    // stand a picture of it, and puts where it stands in the story into [moved]
    private fun placeStory(
        target: Target,
        centerX: Float,
        centerY: Float,
        screenWidth: Float,
        toScreen: Matrix,
        screenHeight: Float? = null
    ) {
        val rect = target.rect
        if (rect.width() <= 0 || rect.height() <= 0) return
        mapInverse(centerX, centerY)
        val atX = point[0]
        val atY = point[1]
        val local = localScale(toScreen, atX, atY)
        val scaleX = screenWidth / local[0] / rect.width()
        val height = screenHeight ?: (screenWidth * rect.height() / rect.width())
        val scaleY = height / local[1] / rect.height()
        moved.set(
            atX - rect.width() * scaleX / 2,
            atY - rect.height() * scaleY / 2,
            atX + rect.width() * scaleX / 2,
            atY + rect.height() * scaleY / 2
        )
        val view = target.view ?: return
        // The view scales about its middle, which what shows of it may stand off
        val offsetX = rect.centerX() - target.viewCenterX
        val offsetY = rect.centerY() - target.viewCenterY
        view.pivotX = view.width / 2f
        view.pivotY = view.height / 2f
        view.translationX = atX - target.viewCenterX - offsetX * scaleX
        view.translationY = atY - target.viewCenterY - offsetY * scaleY
        view.scaleX = scaleX
        view.scaleY = scaleY
    }

    // How many pixels of the screen a pixel of the story takes across and down at (x, y) of the
    // story, and on average
    // Where a close button stands on the screen [way] along, into [point]: it keeps to the
    // window's top corner nearest to it, as the source's and the story's each keep to theirs,
    // standing off it as far as the source's does on the source, in screen pixels, and as far as
    // the story's does in the story once open, so it never leaves the window's corner as the
    // corners lead or trail. [storyShown] is in the story's own pixels, which [storyWidth] wide.
    private fun placeInCorner(
        source: RectF,
        storyShown: RectF,
        storyWidth: Float,
        way: Float,
        visible: RectF,
        toScreen: Matrix
    ) {
        val isEnd = sourceRectOfPart.centerX() > source.centerX()
        val cornerX = if (isEnd) visible.right else visible.left
        val cornerY = visible.top
        val local = localScale(toScreen, cornerX, cornerY)
        // Off the corner in the story's own pixels: the source's as the window shows it now, and
        // the story's
        val sourceOffsetX = if (isEnd) {
            source.right - sourceRectOfPart.centerX()
        } else {
            sourceRectOfPart.centerX() - source.left
        }
        val offsetX = lerp(
            sourceOffsetX / local[0],
            if (isEnd) storyWidth - storyShown.centerX() else storyShown.centerX(),
            way
        )
        val offsetY = lerp(
            (sourceRectOfPart.centerY() - source.top) / local[1],
            storyShown.centerY(),
            way
        )
        map(toScreen, cornerX + if (isEnd) -offsetX else offsetX, cornerY + offsetY)
    }

    private fun localScale(toScreen: Matrix, x: Float, y: Float): FloatArray {
        map(toScreen, x, y)
        val originX = point[0]
        val originY = point[1]
        map(toScreen, x + 1, y)
        val acrossX = point[0] - originX
        val acrossY = point[1] - originY
        map(toScreen, x, y + 1)
        val downX = point[0] - originX
        val downY = point[1] - originY
        return floatArrayOf(
            max(0.0001f, hypot(acrossX, acrossY)),
            max(0.0001f, hypot(downX, downY)),
            max(0.0001f, sqrt(abs(acrossX * downY - acrossY * downX)))
        )
    }

    private fun map(matrix: Matrix, x: Float, y: Float) {
        point[0] = x
        point[1] = y
        matrix.mapPoints(point)
    }

    private fun mapInverse(x: Float, y: Float) = map(inverse, x, y)

    private companion object {
        const val OPAQUE = 255

        // The part of [parts] nearest to [part] in the source
        fun nearest(part: Part, parts: List<Part>): Part? {
            val x = part.from.centerX()
            val y = part.from.centerY()
            return parts.minByOrNull {
                hypot(
                    maxOf(it.from.left - x, 0f, x - it.from.right),
                    maxOf(it.from.top - y, 0f, y - it.from.bottom)
                )
            }
        }

        fun lerp(from: Float, to: Float, progress: Float) = from + (to - from) * progress

        fun smoothStep(start: Float, end: Float, x: Float): Float {
            val t = ((x - start) / (end - start)).coerceIn(0f, 1f)
            return t * t * (3 - 2 * t)
        }

        fun toAlpha(amount: Float) = (amount * OPAQUE).roundToInt().coerceIn(0, OPAQUE)
    }
}
