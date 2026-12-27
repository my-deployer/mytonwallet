package io.mywallet.app_air.uimarket.viewControllers.market.views

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import androidx.core.graphics.ColorUtils
import io.mywallet.app_air.uicomponents.R as UIComponentsR
import io.mywallet.app_air.uicomponents.drawable.WRippleDrawable
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.image.WCustomImageView
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.WView
import io.mywallet.app_air.uimarket.viewControllers.market.MarketToken
import io.mywallet.app_air.walletbasecontext.theme.ThemeManager
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha
import io.mywallet.app_air.walletcontext.utils.lerpColor

@SuppressLint("ViewConstructor")
class MarketMoverItemView(context: Context, private val onTap: (MarketToken) -> Unit) :
    WView(context),
    WThemedView {
    private val ripple = WRippleDrawable.create(26f.dp)
    private val chartView = MarketChartView(context)
    private val iconView = WCustomImageView(context)
    private val nameLabel = WLabel(context).apply {
        setStyle(16f, WFont.Medium)
        setSingleLine()
        ellipsize = TextUtils.TruncateAt.END
        gravity = Gravity.CENTER
    }
    private val subtitleLabel = MarketPriceChangeLabel(context)
    private var marketToken: MarketToken? = null

    init {
        id = UIComponentsR.id.market_mover
        background = ripple
        clipToOutline = true
        addView(chartView, LayoutParams(MATCH_PARENT, 42.dp))
        addView(iconView, LayoutParams(48.dp, 48.dp))
        addView(nameLabel, LayoutParams(0, WRAP_CONTENT))
        addView(subtitleLabel, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        setConstraints {
            toBottom(chartView)
            toCenterX(chartView)
            toTop(iconView, 15f)
            toCenterX(iconView)
            topToBottom(nameLabel, iconView, 7f)
            toStart(nameLabel, 8f)
            toEnd(nameLabel, 8f)
            topToBottom(subtitleLabel, nameLabel, 2f)
            toCenterX(subtitleLabel)
        }
        isClickable = true
        setOnClickListener { marketToken?.let(onTap) }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        // RecyclerView can reattach a cached card without rebinding it after a theme change.
        updateTheme()
    }

    fun configure(token: MarketToken) {
        marketToken = token
        iconView.set(Content.of(token.token, showChain = true))
        nameLabel.text = token.name
        subtitleLabel.configure(token)
        contentDescription = "${token.name}, ${token.priceText.orEmpty()}, ${token.changeText}"
        if (isAttachedToWindow) updateTheme()
    }

    override fun updateTheme() {
        val chart = marketToken?.chart
        chartView.configure(chart)
        ripple.backgroundColor =
            chart?.tint?.colorWithAlpha(15) ?: WColor.TrinaryBackground.color
        ripple.rippleColor = WColor.BackgroundRipple.color
        nameLabel.setTextColor(WColor.PrimaryText.color)
        subtitleLabel.updateTheme()
    }
}

private class MarketChartView(context: Context) : View(context) {
    private val linePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 2f.dp
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
    }
    private val linePath = Path()
    private val fillPath = Path()
    private var chart: MarketToken.Chart? = null

    init {
        id = generateViewId()
    }

    fun configure(value: MarketToken.Chart?) {
        chart = value
        if (value != null) {
            val color = sparklineColor(value.tint, ThemeManager.isDark)
            linePaint.color = color
            fillPaint.color = color.colorWithAlpha(24)
        }
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val chart = chart ?: return
        if (chart.points.size < 2 || width == 0 || height == 0) return

        linePath.reset()
        fillPath.reset()

        chart.points.forEachIndexed { index, point ->
            val x = index * width.toFloat() / (chart.points.lastIndex)
            val y = point.coerceIn(0f, 1f) * (height - 4.dp) + 2.dp
            if (index == 0) {
                linePath.moveTo(x, y)
                fillPath.moveTo(x, y)
            } else {
                linePath.lineTo(x, y)
                fillPath.lineTo(x, y)
            }
        }
        fillPath.lineTo(width.toFloat(), height.toFloat())
        fillPath.lineTo(0f, height.toFloat())
        fillPath.close()
        canvas.drawPath(fillPath, fillPaint)
        canvas.drawPath(linePath, linePaint)
    }
}

// Match Classic's Lab lightness limits while leaving the card tint unchanged.
private fun sparklineColor(tint: Int, isDark: Boolean): Int {
    val target = if (isDark) Color.WHITE else Color.BLACK
    val lab = DoubleArray(3)
    var color = tint
    for (percent in 5..100 step 5) {
        ColorUtils.colorToLAB(color, lab)
        val lightness = lab[0]
        if ((isDark && lightness >= 56) || (!isDark && lightness <= 52)) break
        color = lerpColor(tint, target, percent / 100f)
    }
    return color
}
