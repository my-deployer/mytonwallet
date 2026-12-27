package io.mywallet.app_air.uifutures.viewControllers.futures.onboarding

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BlurMaskFilter
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Region
import android.graphics.drawable.Drawable
import android.os.Build
import io.mywallet.app_air.uicomponents.extensions.addSuperellipse
import io.mywallet.app_air.uicomponents.helpers.FontFamily
import io.mywallet.app_air.uicomponents.helpers.FontManager
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.typeface
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.colorForTheme
import io.mywallet.app_air.walletbasecontext.utils.getDrawableCompat
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.pow
import kotlin.math.round
import kotlin.math.roundToInt

private const val MISANS_SIZE_OFFSET = 0.5f
private const val TABULAR_FIGURES = "tnum"
internal const val GLASS_FILL = 0.86f
private const val GLASS_HIGHLIGHT_ALPHA = 0.95f
private const val GLASS_RIM_ALPHA = 0.6f

// Shadows are blurry, so their bitmaps are drawn at half the screen's resolution
private const val SHADOW_RESOLUTION = 0.5f

// A growing shape's shadow is blurred at sizes this ratio apart, and only this many shapes' outlines
// are kept
private const val GROWING_SHADOW_STEP = 1.06f
private const val GROWING_SHAPES_KEPT = 8

// Android turns a blur radius into a Gaussian sigma as `radius * 0.57735 + 0.5`
private const val BLUR_SIGMA_SCALE = 0.57735f
private const val BLUR_SIGMA_OFFSET = 0.5f
private const val CAPSULE_HEIGHT = 40f
private const val CAPSULE_WIDTH = 120f
private const val DRAWABLE_BOUNDS = 100
private const val OPAQUE = 255

// Layers for fading a group reach far past any group, in its units
private const val LAYER_EXTENT = 2000f

// CSS `grayscale()` weights
private const val LUMA_RED = 0.2126f
private const val LUMA_GREEN = 0.7152f
private const val LUMA_BLUE = 0.0722f
private const val DIM_BRIGHTNESS = 0.28f

/** The Air light palette: the stories always draw light surfaces on their colored fields. */
internal object StoryColors {
    val background = WColor.Background.colorForTheme(false)
    val text = WColor.PrimaryText.colorForTheme(false)
    val secondaryText = WColor.SecondaryText.colorForTheme(false)
    val tint = WColor.Tint.colorForTheme(false)
    val green = WColor.Green.colorForTheme(false)
    val red = WColor.Red.colorForTheme(false)
    val buy = WColor.Buy.colorForTheme(false)
    val sell = WColor.Sell.colorForTheme(false)
    val separator = WColor.Separator.colorForTheme(false)
    val connector = WColor.Thumb.colorForTheme(false)
    val ripple = WColor.BackgroundRipple.colorForTheme(false)
}

/** [color] with its alpha multiplied by [opacity]. */
internal fun fade(color: Int, opacity: Double): Int {
    val alpha = (Color.alpha(color) * opacity.coerceIn(0.0, 1.0)).roundToInt()
    return (color and 0x00FFFFFF) or (alpha shl 24)
}

internal fun mix(from: Int, to: Int, progress: Double): Int {
    val amount = progress.coerceIn(0.0, 1.0)
    fun channel(shift: Int): Int {
        val start = (from shr shift) and 0xFF
        val end = (to shr shift) and 0xFF
        return (start + (end - start) * amount).roundToInt()
    }
    return (channel(24) shl 24) or (channel(16) shl 16) or (channel(8) shl 8) or channel(0)
}

/** A group's glass surface, which a hand-off morphs from one page's to the next one's. */
internal class StorySurface(
    val width: Float,
    val height: Float,
    val radius: Float,
    val fillAlpha: Float,
    val rimAlpha: Float,
    val shadow: StoryShadow,
    /** How far the surface was scaled up from its own size; its shadow grows with it. */
    val zoom: Float = 1f
) {
    fun scaled(scale: Float) = StorySurface(
        width * scale,
        height * scale,
        radius * scale,
        fillAlpha,
        rimAlpha,
        shadow,
        zoom * scale
    )
}

/** CSS shadow layers (`box-shadow` or `drop-shadow`): offset down, blur, spread, black's alpha. */
internal class StoryShadow(vararg val layers: Layer) {
    class Layer(val offsetY: Float, blur: Float, val spread: Float, val alpha: Float) {
        val sigma = blur / 2
    }

    val margin = layers.maxOf { 3 * it.sigma + abs(it.offsetY) + abs(it.spread) } + 1

    companion object {
        val CARD = StoryShadow(Layer(2f, 6f, 0f, 0.08f), Layer(16f, 32f, -12f, 0.28f))
        val SHEET = StoryShadow(Layer(2f, 6f, 0f, 0.10f), Layer(22f, 44f, -14f, 0.34f))
        val TILE = StoryShadow(Layer(8f, 20f, -10f, 0.25f))
        val DOT = StoryShadow(Layer(1f, 3f, 0f, 0.18f))

        /** The white elevated chip. */
        val CHIP = StoryShadow(Layer(2f, 2f, 0f, 0.14f), Layer(6f, 8f, 0f, 0.16f))
    }
}

/**
 * Draws the stories' surfaces in design units (1 unit is 1 px of the 402-wide boards): text, glass
 * with superellipse corners, shadows, drawables. [scale] is the screen pixels per unit.
 */
internal class StoryPainter(private val context: Context, val isRtl: Boolean) {
    /** Pixels per dp, which drawables measure their natural size in. */
    val density = context.resources.displayMetrics.density

    var scale = 1f
        set(value) {
            if (field == value) return
            field = value
            shadows.clear()
        }

    /**
     * Whether its shapes take a new size each frame, as a copy growing into a story's card does.
     * Their shadows are then blurred only at sizes a few percent apart and stretched over the
     * sizes in between, and only the latest shapes' outlines are kept.
     */
    var hasGrowingShapes = false

    val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    private val textPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val fontMetrics = Paint.FontMetrics()
    private val bitmapPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val layerPaint = Paint()
    private val drawables = HashMap<Int, Drawable>()
    private val superellipses = HashMap<ShapeKey, Path>()
    private val highlights = HashMap<ShapeKey, Path>()
    private val rims = HashMap<ShapeKey, Path>()
    private val shadows = HashMap<ShadowKey, Bitmap>()
    private val sourceRect = Rect()
    private val targetRect = RectF()
    private val morphPath = Path()
    private val morphHighlight = Path()
    private val morphRim = Path()

    private data class ShapeKey(val width: Float, val height: Float, val radius: Float)

    private data class ShadowKey(
        val shape: ShapeKey,
        val shadow: StoryShadow,
        val isOutside: Boolean
    )

    /** Sets the style for [measure] and [drawText]; Mi Sans runs 0.5 smaller, as in the app. */
    fun setText(size: Float, font: WFont, color: Int, isTabular: Boolean = false): Paint {
        val isMiSans = FontManager.activeFont == FontFamily.MISANS
        textPaint.typeface = font.typeface
        textPaint.textSize =
            if (isMiSans && font != WFont.Balance) size - MISANS_SIZE_OFFSET else size
        textPaint.color = color
        textPaint.fontFeatureSettings = if (isTabular) TABULAR_FIGURES else null
        return textPaint
    }

    fun measure(text: String): Float = textPaint.measureText(text)

    /** Draws [text] in a CSS line box of [lineHeight] whose top is [top]. */
    fun drawText(
        canvas: Canvas,
        text: String,
        x: Float,
        top: Float,
        lineHeight: Float,
        align: Paint.Align = Paint.Align.LEFT
    ) {
        textPaint.textAlign = align
        textPaint.getFontMetrics(fontMetrics)
        val baseline = top + lineHeight / 2 - (fontMetrics.ascent + fontMetrics.descent) / 2
        canvas.drawText(text, x, baseline, textPaint)
    }

    /** The x of a box of [width] at [x] in a row of [rowWidth], mirrored for right-to-left. */
    fun mirror(x: Float, width: Float, rowWidth: Float) = if (isRtl) rowWidth - x - width else x

    fun superellipse(width: Float, height: Float, radius: Float): Path {
        if (hasGrowingShapes && superellipses.size >= GROWING_SHAPES_KEPT) {
            superellipses.clear()
            highlights.clear()
            rims.clear()
        }
        return superellipses.getOrPut(ShapeKey(width, height, radius)) {
            Path().apply { addSuperellipse(0f, 0f, width, height, radius) }
        }
    }

    /** Light frosted glass: white 86 %, a 1 px white rim and a faint top highlight. */
    fun drawGlass(
        canvas: Canvas,
        left: Float,
        top: Float,
        width: Float,
        height: Float,
        radius: Float,
        fillAlpha: Float = GLASS_FILL,
        hasRim: Boolean = true
    ) {
        val key = ShapeKey(width, height, radius)
        canvas.save()
        canvas.translate(left, top)
        fill.shader = null
        fill.color = fade(Color.WHITE, fillAlpha.toDouble())
        canvas.drawPath(superellipse(width, height, radius), fill)
        if (hasRim) {
            val highlight = highlights.getOrPut(key) {
                Path().apply {
                    addRect(0f, 0f, width, 1f, Path.Direction.CW)
                    op(superellipse(width, height, radius), Path.Op.INTERSECT)
                }
            }
            fill.color = fade(Color.WHITE, GLASS_HIGHLIGHT_ALPHA.toDouble())
            canvas.drawPath(highlight, fill)
            val rim = rims.getOrPut(key) {
                Path().apply { addSuperellipse(0.5f, 0.5f, width - 1, height - 1, radius - 0.5f) }
            }
            stroke.color = fade(Color.WHITE, GLASS_RIM_ALPHA.toDouble())
            stroke.strokeWidth = 1f
            stroke.pathEffect = null
            canvas.drawPath(rim, stroke)
        }
        canvas.restore()
    }

    /** A round rect's shadow; [isOutside] leaves the shape itself clear, so glass never greys. */
    fun drawShadow(
        canvas: Canvas,
        left: Float,
        top: Float,
        width: Float,
        height: Float,
        radius: Float,
        shadow: StoryShadow,
        isOutside: Boolean,
        opacity: Double = 1.0
    ) {
        if (opacity <= 0) return
        val margin = shadow.margin
        if (hasGrowingShapes) {
            // Made at the nearest size of a scale a few percent a step, and stretched over this one
            val bitmap = shadowBitmap(
                ShapeKey(growingStep(width), growingStep(height), radius),
                shadow,
                isOutside
            )
            targetRect.set(
                left - margin,
                top - margin,
                left + width + margin,
                top + height + margin
            )
            bitmapPaint.color = fade(Color.BLACK, opacity)
            canvas.drawBitmap(bitmap, null, targetRect, bitmapPaint)
            return
        }
        val bitmap = shadowBitmap(ShapeKey(width, height, radius), shadow, isOutside)
        val resolution = shadowResolution
        targetRect.set(
            left - margin,
            top - margin,
            left - margin + bitmap.width / resolution,
            top - margin + bitmap.height / resolution
        )
        bitmapPaint.color = fade(Color.BLACK, opacity)
        canvas.drawBitmap(bitmap, null, targetRect, bitmapPaint)
    }

    /** A capsule's shadow at any size, stretched from one capsule's caps and middle column. */
    fun drawCapsuleShadow(canvas: Canvas, box: RectF, shadow: StoryShadow, opacity: Double) {
        if (opacity <= 0) return
        val bitmap = shadowBitmap(
            ShapeKey(CAPSULE_WIDTH, CAPSULE_HEIGHT, CAPSULE_HEIGHT / 2),
            shadow,
            isOutside = false
        )
        val resolution = shadowResolution
        val margin = shadow.margin
        val ratio = box.height() / CAPSULE_HEIGHT
        val cap = CAPSULE_HEIGHT / 2
        val top = box.top - margin * ratio
        val bottom = box.top + (bitmap.height / resolution - margin) * ratio
        bitmapPaint.color = fade(Color.BLACK, opacity)

        val leftEnd = ((margin + cap) * resolution).toInt()
        sourceRect.set(0, 0, leftEnd, bitmap.height)
        val leftCapEnd = box.left + (leftEnd / resolution - margin) * ratio
        targetRect.set(box.left - margin * ratio, top, leftCapEnd, bottom)
        canvas.drawBitmap(bitmap, sourceRect, targetRect, bitmapPaint)

        val rightStart = ((margin + CAPSULE_WIDTH - cap) * resolution).toInt()
        sourceRect.set(rightStart, 0, bitmap.width, bitmap.height)
        val rightCapStart = box.right + (rightStart / resolution - margin - CAPSULE_WIDTH) * ratio
        val rightEnd = box.right + (bitmap.width / resolution - margin - CAPSULE_WIDTH) * ratio
        targetRect.set(rightCapStart, top, rightEnd, bottom)
        canvas.drawBitmap(bitmap, sourceRect, targetRect, bitmapPaint)

        val middle = ((margin + CAPSULE_WIDTH / 2) * resolution).toInt()
        sourceRect.set(middle, 0, middle + 1, bitmap.height)
        targetRect.set(leftCapEnd, top, rightCapStart, bottom)
        if (rightCapStart >
            leftCapEnd
        ) {
            canvas.drawBitmap(bitmap, sourceRect, targetRect, bitmapPaint)
        }
    }

    fun drawable(resId: Int, tint: Int? = null): Drawable = drawables.getOrPut(resId) {
        val drawable = requireNotNull(context.getDrawableCompat(resId)).mutate()
        tint?.let(drawable::setTint)
        drawable
    }

    fun drawDrawable(
        canvas: Canvas,
        drawable: Drawable,
        left: Float,
        top: Float,
        width: Float,
        height: Float,
        opacity: Double = 1.0
    ) {
        val boundsWidth = drawable.intrinsicWidth.takeIf { it > 0 } ?: DRAWABLE_BOUNDS
        val boundsHeight = drawable.intrinsicHeight.takeIf { it > 0 } ?: DRAWABLE_BOUNDS
        canvas.save()
        canvas.translate(left, top)
        canvas.scale(width / boundsWidth, height / boundsHeight)
        drawable.setBounds(0, 0, boundsWidth, boundsHeight)
        drawable.alpha = (opacity.coerceIn(0.0, 1.0) * 255).roundToInt()
        drawable.draw(canvas)
        canvas.restore()
    }

    /** A layer paint for CSS `grayscale(amount) brightness(1 - 0.28 * amount)`. */
    fun dimPaint(amount: Double): Paint {
        val gray = amount.toFloat().coerceIn(0f, 1f)
        val keep = 1 - gray
        val brightness = 1 - DIM_BRIGHTNESS * gray
        val matrix = ColorMatrix(
            floatArrayOf(
                LUMA_RED + (1 - LUMA_RED) * keep, LUMA_GREEN - LUMA_GREEN * keep,
                LUMA_BLUE - LUMA_BLUE * keep, 0f, 0f,
                LUMA_RED - LUMA_RED * keep, LUMA_GREEN + (1 - LUMA_GREEN) * keep,
                LUMA_BLUE - LUMA_BLUE * keep, 0f, 0f,
                LUMA_RED - LUMA_RED * keep, LUMA_GREEN - LUMA_GREEN * keep,
                LUMA_BLUE + (1 - LUMA_BLUE) * keep, 0f, 0f,
                0f, 0f, 0f, 1f, 0f
            )
        )
        matrix.postConcat(ColorMatrix().apply { setScale(brightness, brightness, brightness, 1f) })
        layerPaint.colorFilter = ColorMatrixColorFilter(matrix)
        layerPaint.alpha = OPAQUE
        return layerPaint
    }

    /**
     * A glass surface on its way from [from] to [to], at [progress] of a morph that moves it to
     * [rect]: corners, fill, rim and shadows are blended. Returns its outline, valid until the next
     * call.
     */
    fun drawMorphingSurface(
        canvas: Canvas,
        rect: RectF,
        from: StorySurface,
        to: StorySurface,
        progress: Double
    ): Path {
        val amount = progress.toFloat()
        val radius = from.radius + (to.radius - from.radius) * amount
        morphPath.reset()
        morphPath.addSuperellipse(rect.left, rect.top, rect.width(), rect.height(), radius)
        // At either end it is exactly that surface, so the hand-off starts and ends without a seam
        val end = when {
            progress <= 0 -> from
            progress >= 1 -> to
            else -> null
        }
        if (end != null) {
            canvas.save()
            canvas.translate(rect.left, rect.top)
            canvas.scale(end.zoom, end.zoom)
            drawShadow(
                canvas,
                0f,
                0f,
                end.width / end.zoom,
                end.height / end.zoom,
                end.radius / end.zoom,
                end.shadow,
                isOutside = true
            )
            canvas.restore()
        } else {
            canvas.save()
            clipOut(canvas, morphPath)
            drawStretchedShadow(canvas, rect, from, 1 - progress)
            drawStretchedShadow(canvas, rect, to, progress)
            canvas.restore()
        }
        fill.shader = null
        fill.color =
            fade(
                Color.WHITE,
                (from.fillAlpha + (to.fillAlpha - from.fillAlpha) * amount).toDouble()
            )
        canvas.drawPath(morphPath, fill)
        val rim = (from.rimAlpha + (to.rimAlpha - from.rimAlpha) * amount).toDouble()
        if (rim > 0) {
            morphHighlight.reset()
            morphHighlight.addRect(rect.left, rect.top, rect.right, rect.top + 1, Path.Direction.CW)
            morphHighlight.op(morphPath, Path.Op.INTERSECT)
            fill.color = fade(Color.WHITE, GLASS_HIGHLIGHT_ALPHA * rim)
            canvas.drawPath(morphHighlight, fill)
            morphRim.reset()
            morphRim.addSuperellipse(
                rect.left + 0.5f,
                rect.top + 0.5f,
                rect.width() - 1,
                rect.height() - 1,
                radius - 0.5f
            )
            stroke.color = fade(Color.WHITE, GLASS_RIM_ALPHA * rim)
            stroke.strokeWidth = 1f
            stroke.pathEffect = null
            canvas.drawPath(morphRim, stroke)
        }
        return morphPath
    }

    /** The shadow of [surface], stretched to [rect]. */
    private fun drawStretchedShadow(
        canvas: Canvas,
        rect: RectF,
        surface: StorySurface,
        opacity: Double
    ) {
        if (opacity <= 0) return
        // The shadow of the surface at its own size, stretched as its zoom stretches it
        val width = surface.width / surface.zoom
        val height = surface.height / surface.zoom
        val shape = ShapeKey(width, height, surface.radius / surface.zoom)
        val bitmap = shadowBitmap(shape, surface.shadow, isOutside = false)
        val resolution = shadowResolution
        val margin = surface.shadow.margin
        val scaleX = rect.width() / width
        val scaleY = rect.height() / height
        val left = rect.left - margin * scaleX
        val top = rect.top - margin * scaleY
        targetRect.set(
            left,
            top,
            left + bitmap.width / resolution * scaleX,
            top + bitmap.height / resolution * scaleY
        )
        bitmapPaint.color = fade(Color.BLACK, opacity)
        canvas.drawBitmap(bitmap, null, targetRect, bitmapPaint)
    }

    private fun clipOut(canvas: Canvas, path: Path) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            canvas.clipOutPath(path)
        } else {
            @Suppress("DEPRECATION")
            canvas.clipPath(path, Region.Op.DIFFERENCE)
        }
    }

    /** Draws [draw] at [opacity], through a layer while it is translucent. */
    fun drawFaded(canvas: Canvas, opacity: Double, draw: () -> Unit) {
        if (opacity <= 0) return
        if (opacity >= 1) {
            draw()
            return
        }
        val layer = canvas.saveLayerAlpha(
            -LAYER_EXTENT,
            -LAYER_EXTENT,
            LAYER_EXTENT,
            LAYER_EXTENT,
            (opacity * OPAQUE).roundToInt()
        )
        draw()
        canvas.restoreToCount(layer)
    }

    private val shadowResolution get() = max(1f, scale * SHADOW_RESOLUTION)

    private fun growingStep(size: Float): Float {
        if (size <= 1f) return size
        return GROWING_SHADOW_STEP.pow(round(ln(size) / ln(GROWING_SHADOW_STEP)))
    }

    private fun shadowBitmap(shape: ShapeKey, shadow: StoryShadow, isOutside: Boolean): Bitmap =
        shadows.getOrPut(ShadowKey(shape, shadow, isOutside)) {
            makeShadowBitmap(shape, shadow, isOutside)
        }

    private fun makeShadowBitmap(shape: ShapeKey, shadow: StoryShadow, isOutside: Boolean): Bitmap {
        val resolution = shadowResolution
        val margin = shadow.margin
        val bitmap = Bitmap.createBitmap(
            max(1, ceil((shape.width + 2 * margin) * resolution).toInt()),
            max(1, ceil((shape.height + 2 * margin) * resolution).toInt()),
            Bitmap.Config.ALPHA_8
        )
        val canvas = Canvas(bitmap)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        val rect = RectF()
        for (layer in shadow.layers) {
            val sigma = layer.sigma * resolution
            paint.maskFilter = if (sigma > BLUR_SIGMA_OFFSET) {
                BlurMaskFilter(
                    (sigma - BLUR_SIGMA_OFFSET) / BLUR_SIGMA_SCALE,
                    BlurMaskFilter.Blur.NORMAL
                )
            } else {
                null
            }
            paint.color = fade(Color.BLACK, layer.alpha.toDouble())
            rect.set(
                (margin - layer.spread) * resolution,
                (margin + layer.offsetY - layer.spread) * resolution,
                (margin + shape.width + layer.spread) * resolution,
                (margin + shape.height + layer.offsetY + layer.spread) * resolution
            )
            val radius = shape.radius * resolution
            canvas.drawRoundRect(rect, radius, radius, paint)
        }
        if (isOutside) {
            val clear = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                xfermode = PorterDuffXfermode(PorterDuff.Mode.CLEAR)
            }
            val path = Path().apply {
                addSuperellipse(
                    margin * resolution,
                    margin * resolution,
                    shape.width * resolution,
                    shape.height * resolution,
                    shape.radius * resolution
                )
            }
            canvas.drawPath(path, clear)
        }
        return bitmap
    }
}
