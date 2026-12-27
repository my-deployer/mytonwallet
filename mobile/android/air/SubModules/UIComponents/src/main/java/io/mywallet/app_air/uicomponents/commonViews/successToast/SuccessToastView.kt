package io.mywallet.app_air.uicomponents.commonViews.successToast

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RectF
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewOutlineProvider
import android.widget.FrameLayout
import android.widget.LinearLayout
import io.mywallet.app_air.uicomponents.R
import io.mywallet.app_air.uicomponents.commonViews.confirmation.ConfirmationAsset
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.glass.GlassFlavor
import io.mywallet.app_air.uicomponents.glass.GlassProviders
import io.mywallet.app_air.uicomponents.glass.WGlassView
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.image.WCustomImageView
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import kotlin.math.roundToInt

/**
 * The toast after a confirmed action: iOS's overlay toast, as Telegram's undo overlay, with a picture of what the
 * action moved, what it did in bold and what it moved on the line under it; without a title the line takes both.
 * A tap anywhere on it opens the details.
 *
 * Its outline is the drop it opens from: a round drop around its picture that spreads into the panel.
 */
@SuppressLint("ViewConstructor")
internal class SuccessToastView(context: Context, toast: SuccessToast) : FrameLayout(context) {
    private val glass = WGlassView(context).apply {
        flavor = GlassFlavor.FROSTED
        liquidGlass = false
        setRadius(CORNER_RADIUS_DP.dp.toFloat())
        setProvider(GlassProviders.overlayToast())
    }

    private val content = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = MINIMUM_HEIGHT_DP.dp
        // The toast reads its description as one
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        setPaddingRelative(
            PADDING_START_DP.dp,
            PADDING_VERTICAL_DP.dp,
            PADDING_END_DP.dp,
            PADDING_VERTICAL_DP.dp
        )
    }

    private var dropCenterX = 0f
    private var dropCenterY = 0f
    private var dropWidth = 0f
    private var dropHeight = 0f
    private var dropRadius = 0f

    // The picture, which the assets of the header land in, and the texts after it
    private val picture: View? = makePicture(toast)
    private val texts = makeTexts(toast)

    // The drop the panel and the content are cut to, and the shadow follows. The toast itself doesn't clip, so what
    // flies out from under its content, over its panel, can leave it.
    private val dropOutline = object : ViewOutlineProvider() {
        override fun getOutline(view: View, outline: Outline) {
            val left = (dropCenterX - dropWidth / 2f).roundToInt()
            val top = (dropCenterY - dropHeight / 2f).roundToInt()
            outline.setRoundRect(
                left,
                top,
                left + dropWidth.roundToInt(),
                top + dropHeight.roundToInt(),
                dropRadius
            )
        }
    }

    private val panel = FrameLayout(context).apply {
        outlineProvider = dropOutline
        clipToOutline = true
        addView(glass, LayoutParams(MATCH_PARENT, MATCH_PARENT))
    }

    init {
        id = R.id.success_toast
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
        isClickable = true
        clipChildren = false
        outlineProvider = dropOutline
        content.outlineProvider = dropOutline
        content.clipToOutline = true
        addView(panel, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        picture?.let { picture ->
            content.addView(picture)
            (picture.layoutParams as LinearLayout.LayoutParams).marginEnd = PICTURE_GAP_DP.dp
        }
        content.addView(
            texts,
            LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        )
        addView(content, LayoutParams(MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        contentDescription = listOfNotNull(toast.title, toast.detail).joinToString(", ")
        showFull()
    }

    /** The glass blurs [root], the screen under the toast once the flow under the veil has closed */
    fun attachBlurRoot(root: ViewGroup?) {
        glass.setupWith(root)
    }

    fun setContentAlpha(alpha: Float) {
        content.alpha = alpha
    }

    /** The drop's middle, size and rounding, in the toast */
    fun setDrop(centerX: Float, centerY: Float, width: Float, height: Float, radius: Float) {
        dropCenterX = centerX
        dropCenterY = centerY
        dropWidth = width
        dropHeight = height
        dropRadius = radius
        invalidateOutline()
        panel.invalidateOutline()
        content.invalidateOutline()
    }

    fun showFull() {
        setDrop(
            width / 2f,
            height / 2f,
            width.toFloat(),
            height.toFloat(),
            CORNER_RADIUS_DP.dp.toFloat()
        )
    }

    /**
     * As tall as its content. The glass and the pieces fill the toast, and as views without a size of their own they
     * would take all the room the toast is given, stretching it over the screen, so they take the content's size.
     */
    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        measureChild(content, widthMeasureSpec, heightMeasureSpec)
        val width = content.measuredWidth
        val height = content.measuredHeight
        val exactWidth = MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY)
        val exactHeight = MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY)
        for (index in 0 until childCount) {
            val child = getChildAt(index)
            if (child !== content) child.measure(exactWidth, exactHeight)
        }
        setMeasuredDimension(width, height)
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        // Laid out anew, as on a turn, once the drop has spread into the panel
        if (dropWidth >= oldw && dropHeight >= oldh) showFull()
    }

    /** Where the picture stands in the toast, or null without one */
    fun pictureRect(): RectF? {
        val picture = picture ?: return null
        val left = (content.left + picture.left).toFloat()
        val top = (content.top + picture.top).toFloat()
        return RectF(left, top, left + picture.width, top + picture.height)
    }

    /** Where each asset of the picture stands in the toast, as a swap's two coins, overlapping */
    fun pictureAssetRects(): List<RectF> {
        val picture = picture as? ViewGroup ?: return emptyList()
        val origin = pictureRect() ?: return emptyList()
        return (0 until picture.childCount).map { index ->
            val child = picture.getChildAt(index)
            RectF(
                origin.left + child.left,
                origin.top + child.top,
                origin.left + child.right,
                origin.top + child.bottom
            )
        }
    }

    /** The corner radius of each asset of the picture, which shows several in a row */
    fun pictureAssetCornerRadii(): List<Float> =
        (picture as? SuccessToastAssetsView)?.cornerRadii.orEmpty()

    /** The gap the picture cuts around each asset that lies over the one before */
    val pictureAssetGap: Float
        get() = (picture as? SuccessToastAssetsView)?.gap ?: 0f

    fun setPictureAlpha(alpha: Float) {
        picture?.alpha = alpha
    }

    /** The texts, which fade in alone, the picture showing at once where the assets land */
    fun setTextAlpha(alpha: Float) {
        texts.alpha = alpha
    }

    /** Over the panel, under the picture and the text */
    fun addUnderContent(view: View) {
        addView(view, indexOfChild(content), LayoutParams(MATCH_PARENT, MATCH_PARENT))
    }

    /** The glass, which comes as the panel opens */
    fun setGlassAlpha(alpha: Float) {
        glass.alpha = alpha
    }

    private fun makePicture(toast: SuccessToast): View? {
        if (toast.assets.isNotEmpty()) return SuccessToastAssetsView(context, toast.assets)
        val iconUrl = toast.iconUrl ?: return null
        return WCustomImageView(context).apply {
            defaultRounding = Content.Rounding.Radius(NFT_CORNER_RADIUS_DP.dp.toFloat())
            set(Content.ofUrl(iconUrl))
            layoutParams = LinearLayout.LayoutParams(PICTURE_SIZE_DP.dp, PICTURE_SIZE_DP.dp)
        }
    }

    private fun makeTexts(toast: SuccessToast) = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        toast.title?.let { title ->
            addView(
                makeLabel(WFont.Bold).apply {
                    isSingleLine = true
                    ellipsize = TextUtils.TruncateAt.END
                    text = title
                }
            )
        }
        addView(
            makeLabel(WFont.Regular).apply {
                if (toast.title == null) {
                    isSingleLine = false
                    maxLines = 2
                    ellipsize = TextUtils.TruncateAt.END
                } else {
                    // An address keeps its start and end
                    isSingleLine = true
                    ellipsize = TextUtils.TruncateAt.MIDDLE
                }
                text = toast.detail
            }
        )
    }

    private fun makeLabel(font: WFont) = WLabel(context).apply {
        setStyle(TEXT_SIZE, font)
        // White on the dark glass in either theme
        setTextColor(WColor.White.color)
        textAlignment = TEXT_ALIGNMENT_VIEW_START
        layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
    }

    companion object {
        const val CORNER_RADIUS_DP = 25
        const val MINIMUM_HEIGHT_DP = 50
        private const val PADDING_START_DP = 16
        private const val PADDING_END_DP = 24

        // Two lines get a little more room than the least height leaves them
        private const val PADDING_VERTICAL_DP = 10
        private const val PICTURE_GAP_DP = 16
        private const val TEXT_SIZE = 14f
        internal const val PICTURE_SIZE_DP = 26
        internal const val NFT_CORNER_RADIUS_DP = 8
    }
}

/**
 * The picture of what an action moves in its toast: a token's round icon or an NFT's image rounded by 8 dp, as
 * Telegram's toast with an image draws it, and for several assets up to three overlapping, each cut away around the
 * next
 */
@SuppressLint("ViewConstructor")
private class SuccessToastAssetsView(context: Context, assets: List<ConfirmationAsset>) :
    FrameLayout(context) {
    private val items = assets.take(MAX_ITEMS)
    private val size = SuccessToastView.PICTURE_SIZE_DP.dp
    private val step = STEP_DP.dp
    val gap = GAP_DP.dp

    val cornerRadii: List<Float>
        get() = items.map(::cornerRadius)
    private val clearPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        xfermode = PorterDuffXfermode(PorterDuff.Mode.CLEAR)
    }

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        items.forEach { asset ->
            addView(
                WCustomImageView(context).apply {
                    defaultRounding = Content.Rounding.Radius(cornerRadius(asset))
                    set(asset.content)
                },
                LayoutParams(size, size)
            )
        }
        layoutParams = LinearLayout.LayoutParams(size + step * (items.size - 1), size)
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        val width = right - left
        for (index in 0 until childCount) {
            val offset = index * step
            val x = if (LocaleController.isRTL) width - offset - size else offset
            getChildAt(index).layout(x, 0, x + size, size)
        }
    }

    override fun drawChild(canvas: Canvas, child: View, drawingTime: Long): Boolean {
        val index = indexOfChild(child)
        val next = getChildAt(index + 1) ?: return super.drawChild(canvas, child, drawingTime)
        val layer = canvas.saveLayer(
            child.left.toFloat(),
            child.top.toFloat(),
            child.right.toFloat(),
            child.bottom.toFloat(),
            null
        )
        val isDrawn = super.drawChild(canvas, child, drawingTime)
        val radius = cornerRadius(items[index + 1]) + gap
        canvas.drawRoundRect(
            next.left - gap,
            next.top - gap,
            next.right + gap,
            next.bottom + gap,
            radius,
            radius,
            clearPaint
        )
        canvas.restoreToCount(layer)
        return isDrawn
    }

    private fun cornerRadius(asset: ConfirmationAsset): Float =
        asset.cornerRadius(size.toFloat(), SuccessToastView.NFT_CORNER_RADIUS_DP.dp.toFloat())

    private companion object {
        const val MAX_ITEMS = 3
        const val STEP_DP = 14
        const val GAP_DP = 1.5f
    }
}
