package io.mywallet.uihome.yearRecap.glass

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect

/** A picture to lay on a body, kept until the GPU has it. */
internal class GlassPicture(bitmap: Bitmap) {
    var bitmap: Bitmap? = bitmap
        private set

    fun freeCopy() {
        bitmap = null
    }
}

/** The colors of a matte body. [edge] is in the folds of the grain. */
internal data class GlassTint(val light: Vec3, val dark: Vec3, val edge: Vec3) {
    companion object {
        val BLUE =
            GlassTint(
                Vec3(0.16f, 0.56f, 0.98f),
                Vec3(0.02f, 0.30f, 0.86f),
                Vec3(0.02f, 0.20f, 0.66f)
            )
        val GREEN =
            GlassTint(
                Vec3(0.36f, 0.74f, 0.42f),
                Vec3(0.12f, 0.54f, 0.28f),
                Vec3(0.06f, 0.36f, 0.20f)
            )
        val RED =
            GlassTint(
                Vec3(0.92f, 0.36f, 0.32f),
                Vec3(0.78f, 0.16f, 0.17f),
                Vec3(0.54f, 0.08f, 0.10f)
            )
        val GOLD =
            GlassTint(Vec3(1f, 0.80f, 0.24f), Vec3(0.95f, 0.64f, 0.08f), Vec3(0.72f, 0.42f, 0.04f))
        val FIR =
            GlassTint(
                Vec3(0.19f, 0.57f, 0.28f),
                Vec3(0.045f, 0.365f, 0.19f),
                Vec3(0.01f, 0.21f, 0.12f)
            )

        /** The deep of a fir between its twigs. */
        val BOUGH =
            GlassTint(
                Vec3(0.07f, 0.36f, 0.22f),
                Vec3(0.01f, 0.22f, 0.15f),
                Vec3(0.01f, 0.15f, 0.10f)
            )
        val WOOD =
            GlassTint(
                Vec3(0.80f, 0.53f, 0.32f),
                Vec3(0.50f, 0.28f, 0.14f),
                Vec3(0.37f, 0.19f, 0.09f)
            )
        val SUGAR =
            GlassTint(Vec3(1f, 0.99f, 0.97f), Vec3(0.84f, 0.88f, 0.96f), Vec3(0.66f, 0.72f, 0.86f))
        val PEARL =
            GlassTint(Vec3(0.95f, 0.98f, 1f), Vec3(0.36f, 0.50f, 0.68f), Vec3(0.36f, 0.50f, 0.68f))
        val BRASS =
            GlassTint(Vec3(1f, 0.87f, 0.55f), Vec3(0.62f, 0.42f, 0.15f), Vec3(0.50f, 0.32f, 0.10f))
        val SILVER =
            GlassTint(
                Vec3(0.80f, 0.84f, 0.91f),
                Vec3(0.34f, 0.39f, 0.52f),
                Vec3(0.34f, 0.39f, 0.52f)
            )

        /** With a deep shade, which shows how it swells. */
        val SNOW =
            GlassTint(Vec3(0.97f, 0.985f, 1f), Vec3(0.68f, 0.80f, 1f), Vec3(0.58f, 0.71f, 1f))
        val CLEAR =
            GlassTint(Vec3(0.93f, 0.97f, 1f), Vec3(0.66f, 0.76f, 1f), Vec3(0.72f, 0.82f, 1f))

        /** Where a logo's edge gives its color, in shares of the logo's radius. */
        private val LOGO_EDGE = 0.78f..0.92f
        private const val LOGO_SIDE = 32

        /** The color a round [logo] has along its edge, for a rim around it, or `null` where the logo is transparent. */
        fun ofEdge(logo: Bitmap): GlassTint? {
            val small = Bitmap.createBitmap(LOGO_SIDE, LOGO_SIDE, Bitmap.Config.ARGB_8888)
            Canvas(small).drawBitmap(
                Bitmap.createScaledBitmap(logo, LOGO_SIDE * 4, LOGO_SIDE * 4, true),
                null,
                Rect(0, 0, LOGO_SIDE, LOGO_SIDE),
                Paint(Paint.FILTER_BITMAP_FLAG)
            )
            val pixels = IntArray(LOGO_SIDE * LOGO_SIDE)
            small.getPixels(pixels, 0, LOGO_SIDE, 0, 0, LOGO_SIDE, LOGO_SIDE)
            val middle = (LOGO_SIDE - 1) / 2f
            var sum = Vec3.ZERO
            var weight = 0f
            pixels.forEachIndexed { index, pixel ->
                val way = Vec2(index % LOGO_SIDE - middle, index / LOGO_SIDE - middle)
                if (length(way) * 2 / LOGO_SIDE !in LOGO_EDGE) return@forEachIndexed
                val alpha = Color.alpha(pixel) / 255f
                val color = Vec3(
                    Color.red(pixel) / 255f,
                    Color.green(pixel) / 255f,
                    Color.blue(pixel) / 255f
                )
                sum += color * alpha
                weight += alpha
            }
            if (weight <= 1) return null
            val color = sum / weight
            return GlassTint(mix(color, Vec3.ONE, 0.62f), mix(color, Vec3.ONE, 0.08f), color * 0.8f)
        }
    }
}

/**
 * What a body is made of. Metal, wrapping foil and pearl mirror the sky a little: the look of the rest is in the grain
 * and in how light spreads on it.
 */
internal class GlassSurface private constructor(
    val grain: Grain,
    /** The points a tile takes. */
    val tile: Float,
    val relief: Float,
    /** How much the color differs along the grain. */
    val tone: Float,
    /** How far light gets into it. */
    val softness: Float = 0.1f,
    val wrap: Wrap = Wrap.SIDES,
    /** How much of the edge's color is in the folds of its mesh, whose normals are as long as a place is open. */
    val folds: Float = 0f,
    /** How high drifts rise on it, in points. */
    val drift: Float = 0f,
    /** How bright the wide soft highlight on it is. */
    val sheen: Float = 0f,
    val finish: Finish = Finish.MATT
) {
    /** The tiles that the shader draws, in its order. */
    enum class Grain { PLASTER, SNOW, NEEDLES, WEAVE, WOOD, ROCK, DRIFT, WAX, FOIL, PRINT }

    /** Laid from three sides, running down around the upright axis, or not there at all, in the shader's order. */
    enum class Wrap { SIDES, SLOPE, NONE }

    /**
     * Foil has a print of snowflakes on it, pearl shimmers in all colors, light goes through wax, needles are darker at
     * their roots, a tile is as flat as the icons in the app's settings, silver is polished, clear is a thin wall of
     * clear glass, and a pane is a flat piece of glass in one color. The shader knows them by their order.
     */
    enum class Finish { MATT, METAL, FOIL, PEARL, WAX, NEEDLES, TILE, SILVER, SILK, CLEAR, PANE }

    val isClear get() = finish == Finish.CLEAR

    companion object {
        val PAINT = GlassSurface(Grain.PLASTER, tile = 90f, relief = 0.5f, tone = 0.10f)

        /** What the logo's coin on the wallet's first screen is made of. */
        val ENAMEL =
            GlassSurface(Grain.PLASTER, tile = 90f, relief = 0f, tone = 0f, wrap = Wrap.NONE)

        /** Smooth fresh snow, with a blue shade in the folds between its swells. */
        val SNOW = GlassSurface(
            Grain.SNOW,
            tile = 60f,
            relief = 0.8f,
            tone = 0.03f,
            softness = 0.45f,
            folds = 1f,
            drift = 1.2f
        )
        val BOUGH = GlassSurface(
            Grain.NEEDLES,
            tile = 92f,
            relief = 1.7f,
            tone = 0.40f,
            softness = 0.25f,
            wrap = Wrap.SLOPE
        )
        val NEEDLES = GlassSurface(
            Grain.PLASTER,
            tile = 46f,
            relief = 0f,
            tone = 0f,
            softness = 0.35f,
            finish = Finish.NEEDLES
        )

        /** Thin cloth, on whose front a picture is printed. */
        val SILK = GlassSurface(
            Grain.WEAVE,
            tile = 11f,
            relief = 0.10f,
            tone = 0f,
            softness = 0.5f,
            finish = Finish.SILK
        )
        val WOOD =
            GlassSurface(
                Grain.WOOD,
                tile = 70f,
                relief = 0.6f,
                tone = 0.24f,
                wrap = Wrap.SLOPE,
                folds = 1f
            )
        val ICE =
            GlassSurface(Grain.ROCK, tile = 300f, relief = 0.7f, tone = 0.10f, softness = 0.12f)

        /** From the tint's light color at the top to the dark one at the bottom, just as they are. */
        val TILE =
            GlassSurface(Grain.PLASTER, tile = 90f, relief = 0f, tone = 0f, finish = Finish.TILE)

        /** Of what is behind it, only the sky shows through it. */
        val PANE =
            GlassSurface(Grain.PLASTER, tile = 90f, relief = 0f, tone = 0f, finish = Finish.PANE)

        /** Wrapping paper of a box. */
        val FOIL =
            GlassSurface(Grain.FOIL, tile = 38f, relief = 4.2f, tone = 0f, finish = Finish.FOIL)

        /** The same foil around a large box, on which its folds are wider. */
        val WRAPPING =
            GlassSurface(Grain.FOIL, tile = 70f, relief = 1.1f, tone = 0f, finish = Finish.FOIL)
        val PEARL =
            GlassSurface(Grain.FOIL, tile = 60f, relief = 0.25f, tone = 0f, finish = Finish.PEARL)
        val LACQUER = GlassSurface(
            Grain.PLASTER,
            tile = 90f,
            relief = 0.12f,
            tone = 0.04f,
            softness = 0.15f,
            sheen = 0.34f
        )
        val BRASS =
            GlassSurface(
                Grain.PLASTER,
                tile = 90f,
                relief = 0.12f,
                tone = 0f,
                finish = Finish.METAL
            )
        val SILVER =
            GlassSurface(Grain.PLASTER, tile = 90f, relief = 0f, tone = 0f, finish = Finish.SILVER)
        val WAX = GlassSurface(
            Grain.WAX,
            tile = 130f,
            relief = 0.8f,
            tone = 0.10f,
            softness = 0.75f,
            finish = Finish.WAX
        )

        /** The wall of a glass ball. It goes after all that is seen through it and hides nothing. */
        val CLEAR = GlassSurface(
            Grain.PLASTER,
            tile = 90f,
            relief = 0f,
            tone = 0f,
            wrap = Wrap.NONE,
            finish = Finish.CLEAR
        )
    }
}
