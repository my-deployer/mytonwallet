package io.mywallet.app_air.uicomponents.commonViews.confirmation

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.view.View
import android.widget.FrameLayout
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToastSpinningAssets
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.image.WCustomImageView
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The assets an action moves at 80 dp above its passcode: up to ten overlapping, each ringed in the sheet's
 * background, 56 dp apart or 28 dp when there are more than three, and closer still when the row runs out of width.
 * A token is round and an NFT rounded by 16 dp.
 */
@SuppressLint("ViewConstructor")
class ConfirmationAssetIconsView(context: Context, assets: List<ConfirmationAsset>) :
    FrameLayout(context),
    WThemedView,
    SuccessToastSpinningAssets {

    private val items = assets.take(MAX_ITEMS)
    private val isRinged = items.size > 1
    private val ringWidth = if (isRinged) RING_WIDTH_DP.dp else 0

    private val icons = items.map { asset ->
        WCustomImageView(context).apply {
            id = View.generateViewId()
            defaultRounding = Content.Rounding.Radius(cornerRadius(asset))
            setPadding(ringWidth, ringWidth, ringWidth, ringWidth)
            set(asset.content)
        }
    }

    // A coin turns three times and an NFT once, like a card
    override val spinningAssets: List<Pair<View, Int>>
        get() = icons.mapIndexed { index, icon ->
            icon to if (items[index] is ConfirmationAsset.Nft) NFT_TURNS else COIN_TURNS
        }

    override val assetInset: Int
        get() = ringWidth

    override val assetCornerRadii: List<Float>
        get() = items.map(::cornerRadius)

    init {
        id = View.generateViewId()
        clipChildren = false
        icons.forEach { addView(it, LayoutParams(0, 0)) }
        updateTheme()
    }

    override fun updateTheme() {
        if (!isRinged) return
        icons.forEachIndexed { index, icon ->
            icon.background = GradientDrawable().apply {
                cornerRadius = cornerRadius(items[index]) + ringWidth
                setColor(WColor.SecondaryBackground.color)
            }
        }
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val iconSize = ICON_SIZE_DP.dp + 2 * ringWidth
        val spec = MeasureSpec.makeMeasureSpec(iconSize, MeasureSpec.EXACTLY)
        icons.forEach { it.measure(spec, spec) }
        setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), iconSize)
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        val width = right - left
        val iconSize = bottom - top
        val count = icons.size
        val preferredStep = if (count > DENSE_COUNT) DENSE_STEP_DP.dp else STEP_DP.dp
        val step = if (count > 1) {
            min(
                preferredStep.toFloat(),
                (width - iconSize).toFloat() / (count - 1)
            ).coerceAtLeast(0f)
        } else {
            0f
        }
        val start = (width - iconSize - step * (count - 1)) / 2f
        // Each one lies over the one before it, so in a right-to-left language the row runs from the right
        icons.forEachIndexed { index, icon ->
            val offset = (start + index * step).roundToInt()
            val x = if (LocaleController.isRTL) width - offset - iconSize else offset
            icon.layout(x, 0, x + iconSize, iconSize)
        }
    }

    private fun cornerRadius(asset: ConfirmationAsset): Float =
        asset.cornerRadius(ICON_SIZE_DP.dp.toFloat(), NFT_CORNER_RADIUS_DP.dp.toFloat())

    companion object {
        const val RING_WIDTH_DP = 2
        private const val ICON_SIZE_DP = 80
        private const val MAX_ITEMS = 10
        private const val STEP_DP = 56
        private const val DENSE_STEP_DP = 28
        private const val DENSE_COUNT = 3
        private const val NFT_CORNER_RADIUS_DP = 16
        private const val COIN_TURNS = 3
        private const val NFT_TURNS = 1
    }
}
