package io.mywallet.uihome.yearRecap

import android.content.Context
import android.content.res.AssetManager
import android.graphics.Typeface
import android.graphics.fonts.Font
import android.graphics.fonts.FontFamily
import android.graphics.fonts.FontStyle
import android.os.Build
import androidx.annotation.ChecksSdkIntAtLeast
import androidx.annotation.RequiresApi
import androidx.core.content.res.ResourcesCompat
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.typeface
import io.mywallet.app_air.walletbasecontext.R as BaseR
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.localization.WLanguage
import io.mywallet.app_air.walletbasecontext.logger.Logger
import io.mywallet.uihome.yearRecap.glass.GlassFonts
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap

/**
 * Google Sans, which the texts of the recap's pages and pictures are set in, all but the large numbers. Its files hold
 * Latin and Cyrillic letters. A language with other letters, such as Polish or Thai, has the app's font instead, so
 * that no word is set in two fonts. It is used from any thread.
 */
internal object YearRecapFont {
    private const val LATIN_FILE = "year_recap/fonts/GoogleSans-Latin.ttf"
    private const val CYRILLIC_FILE = "year_recap/fonts/GoogleSans-Cyrillic.ttf"

    /** The font of all the letters that the files miss. */
    private const val SYSTEM_FAMILY = "sans-serif"

    /** Whose letters the files hold, every one of them. */
    private val LANGUAGES = setOf(
        WLanguage.ENGLISH,
        WLanguage.GERMAN,
        WLanguage.SPANISH,
        WLanguage.ITALIAN,
        WLanguage.RUSSIAN,
        WLanguage.UKRAINIAN
    )

    /** Google Sans by weight. */
    private val typefaces = ConcurrentHashMap<Int, Typeface>()

    /** Whether the texts are in Google Sans. Android 10 is the first to make one typeface of several files. */
    val isAvailable
        @ChecksSdkIntAtLeast(api = Build.VERSION_CODES.Q)
        get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            LocaleController.activeLanguage in LANGUAGES

    /** [weight] is one of 400, 500, 600 and 700. */
    fun getTypeface(context: Context, weight: Int): Typeface {
        if (isAvailable) {
            typefaces[weight]?.let { return it }
            try {
                return makeTypeface(context.assets, weight).also { typefaces[weight] = it }
            } catch (error: IOException) {
                Logger.e(
                    Logger.LogTag.HomeVM,
                    "Year recap: unable to load the font: ${error.message}"
                )
            }
        }
        return getAppTypeface(weight)
    }

    fun getFonts(context: Context) = GlassFonts(
        // The font of the app's amounts, which has Latin letters alone, with the system's one for the rest
        number =
            ResourcesCompat.getFont(context, BaseR.font.google_sans_flex_round_bold)
                ?: Typeface.DEFAULT_BOLD,
        title = getTypeface(context, 700),
        label = getTypeface(context, 600),
        row = getTypeface(context, 400),
        boldRow = getTypeface(context, 600)
    )

    private fun getAppTypeface(weight: Int) = when {
        weight >= 600 -> WFont.Bold
        weight >= 500 -> WFont.Medium
        else -> WFont.Regular
    }.typeface

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun makeTypeface(assets: AssetManager, weight: Int): Typeface =
        Typeface.CustomFallbackBuilder(makeFamily(assets, LATIN_FILE, weight))
            .addCustomFallback(makeFamily(assets, CYRILLIC_FILE, weight))
            .setSystemFallback(SYSTEM_FAMILY)
            .setStyle(FontStyle(weight, FontStyle.FONT_SLANT_UPRIGHT))
            .build()

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun makeFamily(assets: AssetManager, file: String, weight: Int): FontFamily {
        val font = Font.Builder(assets, file)
            .setWeight(weight)
            .setFontVariationSettings("'wght' $weight")
            .build()
        return FontFamily.Builder(font).build()
    }
}
