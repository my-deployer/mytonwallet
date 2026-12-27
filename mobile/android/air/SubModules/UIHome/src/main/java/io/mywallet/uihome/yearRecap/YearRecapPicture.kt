package io.mywallet.uihome.yearRecap

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.os.Build
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import androidx.core.graphics.withTranslation
import io.mywallet.app_air.walletbasecontext.R as BaseR
import io.mywallet.app_air.walletbasecontext.utils.density
import io.mywallet.app_air.walletbasecontext.utils.requireDrawableCompat
import io.mywallet.uihome.yearRecap.glass.GlassArtworkMaker
import io.mywallet.uihome.yearRecap.glass.GlassBoard
import io.mywallet.uihome.yearRecap.glass.GlassMoment
import io.mywallet.uihome.yearRecap.glass.GlassStudio
import kotlin.coroutines.resume
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

/** The picture's size in points, which all the measures below are in, and how many pixels a point has. */
private const val PICTURE_WIDTH = 360
private const val PICTURE_HEIGHT = 640
private const val PICTURE_SCALE = 3

/** The room for the artwork over a title and for one over the logo alone. */
private val TITLED_ROOM = 32f..508f
private val SIGNED_ROOM = 44f..568f

/** How large the artwork is over a title, and how much higher than in the middle of its room. */
private const val ARTWORK_SHARE = 0.84f
private const val ARTWORK_LIFT = 18f

/** The number stands closer to its small title than on the pages and further from the text under it. */
private const val LABEL_GAP = 39.5f
private const val NUMBER_GAP = 25f

private const val SIDE_INSET = 24
private const val BOTTOM_INSET = 26

/** Between the title and the logo under it. */
private const val SIGNATURE_GAP = 24
private const val TITLE_SIZE = 24f
private const val TITLE_WEIGHT = 600
private const val TITLE_LINE_LIMIT = 2

/** How small a long title gets to fit its lines, and in how many steps. */
private const val TITLE_LEAST_SCALE = 0.7f
private const val TITLE_SCALE_STEPS = 15
private const val TITLE_OPACITY = 0.88f
private const val SIGNATURE_SIDE = 20

/** Next to the logo's side. */
private const val NAME_SIZE = 0.6875f
private const val NAME_GAP = 0.28f

/** The size of the letters in the drawable of the app's name, in dp. */
private const val NAME_DRAWABLE_SIZE = 32f

/** Every artwork has come to rest by then, and the fireworks of the first page and the last one are open. */
private const val PICTURE_TIME = 5.0

/**
 * A page of the recap as a picture to share, in the proportions of a story: its artwork and text without the player
 * around them.
 */
internal class YearRecapPicture(
    /** What the picture shows, for screen readers. */
    val name: String,
    /** Stands over the app's logo. Without one the picture has the logo alone. */
    val title: String?,
    val makeArtwork: GlassArtworkMaker
) {
    /** 1080 × 1920 pixels, or `null` where the artwork cannot be drawn. It is called on the main thread. */
    suspend fun render(context: Context, studio: GlassStudio): Bitmap? {
        val work = suspendCancellableCoroutine<GlassStudio.Work?> { continuation ->
            studio.build(makeArtwork) { continuation.resume(it) }
        } ?: return null
        work.artwork.load()
        val picture = suspendCancellableCoroutine<Bitmap?> { continuation ->
            studio.drawPicture(
                work,
                GlassMoment(PICTURE_TIME),
                makeBoard(),
                PICTURE_WIDTH * PICTURE_SCALE,
                PICTURE_HEIGHT * PICTURE_SCALE
            ) { continuation.resume(it) }
        } ?: return null
        return withContext(Dispatchers.Default) {
            picture.setHasAlpha(false)
            val canvas = Canvas(picture)
            drawSignature(canvas, context)
            title?.let { drawTitle(canvas, context, it) }
            picture
        }
    }

    private fun makeBoard(): GlassBoard {
        val room = if (title == null) SIGNED_ROOM else TITLED_ROOM
        val width = (PICTURE_WIDTH * PICTURE_SCALE).toFloat()
        val height = (PICTURE_HEIGHT * PICTURE_SCALE).toFloat()
        return GlassBoard.fit(
            RectF(0f, room.start * PICTURE_SCALE, width, room.endInclusive * PICTURE_SCALE),
            width,
            height,
            hasCopy = false,
            share = if (title == null) 1f else ARTWORK_SHARE,
            lift = if (title == null) 0f else ARTWORK_LIFT * PICTURE_SCALE,
            numberGap = NUMBER_GAP,
            labelGap = LABEL_GAP
        )
    }

    /** The app's logo and its name in white, side by side in the middle. The logo stays on the left in any language. */
    private fun drawSignature(canvas: Canvas, context: Context) {
        val side = SIGNATURE_SIDE * PICTURE_SCALE
        val top = (PICTURE_HEIGHT - BOTTOM_INSET - SIGNATURE_SIDE) * PICTURE_SCALE
        // The outlines of the name in the app's own font, with the font's room over and under the letters
        val name = context.requireDrawableCompat(BaseR.drawable.img_welcome_title).mutate()
        val nameScale = side * NAME_SIZE / (NAME_DRAWABLE_SIZE * context.density())
        val nameWidth = (name.intrinsicWidth * nameScale).roundToInt()
        val nameHeight = (name.intrinsicHeight * nameScale).roundToInt()
        val gap = (side * NAME_GAP).roundToInt()
        val left = (canvas.width - side - gap - nameWidth) / 2

        val logo = YearRecapImages.getLogo(context, side)
        val logoRoom =
            RectF(left.toFloat(), top.toFloat(), (left + side).toFloat(), (top + side).toFloat())
        canvas.drawBitmap(
            logo,
            null,
            logoRoom,
            Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
        )

        val nameLeft = left + side + gap
        val nameTop = top + (side - nameHeight) / 2
        name.setTint(Color.WHITE)
        name.setBounds(nameLeft, nameTop, nameLeft + nameWidth, nameTop + nameHeight)
        name.draw(canvas)
    }

    /** Up to two lines of about equal lengths. The title grows up from the signature. */
    private fun drawTitle(canvas: Canvas, context: Context, title: String) {
        val paint = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
            color = Color.WHITE
            alpha = (TITLE_OPACITY * 255).roundToInt()
            typeface = YearRecapFont.getTypeface(context, TITLE_WEIGHT)
        }
        val layout = layOutTitle(title, paint)
        val bottom =
            (PICTURE_HEIGHT - BOTTOM_INSET - SIGNATURE_SIDE - SIGNATURE_GAP) * PICTURE_SCALE
        canvas.withTranslation(
            (SIDE_INSET * PICTURE_SCALE).toFloat(),
            (bottom - layout.height).toFloat()
        ) {
            layout.draw(this)
        }
    }

    private fun layOutTitle(title: String, paint: TextPaint): StaticLayout {
        for (step in 0 until TITLE_SCALE_STEPS) {
            setTitleSize(paint, 1 - (1 - TITLE_LEAST_SCALE) * step / TITLE_SCALE_STEPS)
            val layout = makeTitleBuilder(title, paint).build()
            if (layout.lineCount <= TITLE_LINE_LIMIT) return layout
        }
        setTitleSize(paint, TITLE_LEAST_SCALE)
        return makeTitleBuilder(title, paint)
            .setMaxLines(TITLE_LINE_LIMIT)
            .setEllipsize(TextUtils.TruncateAt.END)
            .build()
    }

    private fun setTitleSize(paint: TextPaint, scale: Float) {
        paint.textSize = TITLE_SIZE * PICTURE_SCALE * scale
    }

    private fun makeTitleBuilder(title: String, paint: TextPaint): StaticLayout.Builder {
        val width = (PICTURE_WIDTH - 2 * SIDE_INSET) * PICTURE_SCALE
        val builder = StaticLayout.Builder.obtain(title, 0, title.length, paint, width)
            .setAlignment(Layout.Alignment.ALIGN_CENTER)
            .setBreakStrategy(Layout.BREAK_STRATEGY_BALANCED)
            .setIncludePad(false)
        // Letters of a taller font get higher lines
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            builder.setUseLineSpacingFromFallbacks(true)
        }
        return builder
    }
}
