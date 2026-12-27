package io.mywallet.app_air.uicomponents.drawable

import android.content.Context
import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.walletbasecontext.utils.getDrawableCompat

/** The generic dApp icon, a white compass on a blue gradient, as iOS draws it */
class DappIconDrawable(context: Context, rounding: Content.Rounding) : Drawable() {

    private val background = ContentGradientDrawable(
        GradientDrawable.Orientation.TOP_BOTTOM,
        GRADIENT_COLORS,
        null
    ).apply {
        setContentRounding(rounding)
    }
    private val compass =
        context.getDrawableCompat(io.mywallet.app_air.icons.R.drawable.ic_dapp_compass)!!.mutate()

    override fun onBoundsChange(bounds: Rect) {
        background.bounds = bounds
        compass.bounds = bounds
    }

    override fun draw(canvas: Canvas) {
        background.draw(canvas)
        compass.draw(canvas)
    }

    override fun setAlpha(alpha: Int) {
        background.alpha = alpha
        compass.alpha = alpha
        invalidateSelf()
    }

    override fun setColorFilter(colorFilter: ColorFilter?) {
        background.colorFilter = colorFilter
        compass.colorFilter = colorFilter
        invalidateSelf()
    }

    @Deprecated("Deprecated in Java", ReplaceWith("PixelFormat.TRANSLUCENT"))
    override fun getOpacity(): Int = PixelFormat.TRANSLUCENT

    private companion object {
        val GRADIENT_COLORS = intArrayOf(0xFF72D5FD.toInt(), 0xFF2A9EF1.toInt())
    }
}
