package io.mywallet.app_air.uicomponents.widgets

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.setPaddingDp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha

@SuppressLint("ViewConstructor")
open class WAlertLabel(
    context: Context,
    textContents: CharSequence? = null,
    alertColor: Int = WColor.Orange.color,
    val handleSize: Float = 4f.dp,
    private val rounding: Float = 12f.dp,
    private val bgAlpha: Int = 31,
    private val coloredText: Boolean = false
) : WLabel(context) {

    var alertColor: Int = alertColor
        set(value) {
            if (field == value) return
            field = value
            applyAlertColor()
        }

    private val paint = Paint().apply {
        style = Paint.Style.FILL
        isAntiAlias = true
    }

    override fun onDraw(canvas: Canvas) {
        canvas.drawRect(0f, 0f, handleSize, height.toFloat(), paint)
        super.onDraw(canvas)
    }

    init {
        id = generateViewId()
        setStyle(14f, WFont.Medium)
        setLineHeight(20f)
        text = textContents
        setPaddingDp(16, 10, 12, 8)
        applyAlertColor()
    }

    private fun applyAlertColor() {
        paint.color = alertColor
        if (coloredText) {
            setTextColor(alertColor)
        }
        setBackgroundColor(alertColor.colorWithAlpha(bgAlpha), rounding, true)
        invalidate()
    }
}
