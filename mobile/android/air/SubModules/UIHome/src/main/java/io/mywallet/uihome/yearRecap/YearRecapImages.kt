package io.mywallet.uihome.yearRecap

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.drawable.Drawable
import androidx.annotation.DrawableRes
import androidx.core.graphics.createBitmap
import io.mywallet.app_air.icons.R
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletbasecontext.utils.requireDrawableCompat
import kotlin.math.max
import kotlin.math.roundToInt

/** The logos and marks that the recap raises figures from or shows as they are. It is used from any thread. */
internal object YearRecapImages {
    private const val GRAM_LOGO_SIDE = 512
    private const val PICTURE_HEIGHT = 256

    /** The app's logo in white on a blue disc, [side] pixels wide. */
    fun getLogo(context: Context, side: Int): Bitmap = getPicture(
        context,
        if (ApplicationContextHolder.isGramWallet) {
            R.drawable.ic_token_gram
        } else {
            R.drawable.ic_logo_coin
        },
        side
    )

    /** The logo of the GRAM token. */
    fun getGramLogo(context: Context) =
        getPicture(context, R.drawable.ic_token_gram, GRAM_LOGO_SIDE)

    /** The white diamond of that logo. */
    fun getGramMark(context: Context) = getPicture(context, R.drawable.ic_gram_mark)

    fun getStarsMark(context: Context) = getPicture(context, R.drawable.ic_telegram_stars_mark)

    /** The paper plane of Telegram. */
    fun getTelegramMark(context: Context) = getPicture(context, R.drawable.ic_telegram_mark)

    // The marks of the summary's rows, which show in one color, whatever theirs is

    fun getTradeMark(context: Context) = getPicture(context, R.drawable.ic_header_action_trade)

    fun getSendMark(context: Context) = getPicture(context, R.drawable.ic_action_send)

    fun getEarnMark(context: Context) = getPicture(context, R.drawable.ic_header_action_earn)

    fun getGiftMark(context: Context) = getPicture(context, R.drawable.ic_gift_filled)

    fun getFlagMark(context: Context) = getPicture(context, R.drawable.ic_flag_filled)

    /** After the title of a page's button, in white as the title. */
    fun getNextIcon(context: Context) = getWhiteIcon(context, R.drawable.ic_chevron_forward)

    fun getShareIcon(context: Context) = getWhiteIcon(context, R.drawable.ic_share_arrow)

    /** [image] for figures to be raised from or to show as it is, [height] pixels tall. */
    fun getPicture(
        context: Context,
        @DrawableRes image: Int,
        height: Int = PICTURE_HEIGHT
    ): Bitmap {
        // Its own copy, as views may draw the same image at another size meanwhile
        val drawable = context.requireDrawableCompat(image).mutate()
        val width =
            max(
                1,
                (height.toFloat() * drawable.intrinsicWidth / drawable.intrinsicHeight).roundToInt()
            )
        val picture = createBitmap(width, height)
        drawable.setBounds(0, 0, width, height)
        drawable.draw(Canvas(picture))
        return picture
    }

    private fun getWhiteIcon(context: Context, @DrawableRes icon: Int): Drawable =
        context.requireDrawableCompat(icon).mutate().apply { setTint(Color.WHITE) }
}
