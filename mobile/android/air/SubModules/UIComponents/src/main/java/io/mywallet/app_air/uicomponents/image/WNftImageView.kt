package io.mywallet.app_air.uicomponents.image

import android.annotation.SuppressLint
import android.content.Context
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.appcompat.widget.AppCompatImageView
import androidx.appcompat.widget.AppCompatTextView
import androidx.core.view.isVisible
import androidx.core.widget.TextViewCompat
import com.facebook.drawee.generic.RoundingParams
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.typeface
import io.mywallet.app_air.uicomponents.widgets.WFrameLayout
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.setRoundedOutline
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ThemeManager
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent

@SuppressLint("ViewConstructor")
class WNftImageView(
    context: Context,
    private var noImageSize: Int,
    private var noImageLabelSpacing: Int,
    private var cornerRadius: Float = 12f.dp
) : WFrameLayout(context),
    WThemedView,
    WalletCore.EventObserver {

    companion object {
        // Keeps the 500 px of a thumbnail, as the decoder may return a picture a quarter smaller than asked for
        private const val FALLBACK_DECODE_SIZE = 667
    }

    private var urls = emptyList<String>()
    private var urlIndex = 0
    private var fallbackUrl: String? = null
    private var thumbnailUrl: String? = null

    // Only a failed image needs the network event. A view that fails while detached retries when it is attached
    private var hasFailed = false
        set(value) {
            if (field == value) return
            field = value
            if (!value) {
                WalletCore.unregisterObserver(this)
            } else if (isAttachedToWindow) {
                WalletCore.registerObserver(this)
            }
        }

    val imageView = WCustomImageView(context).apply {
        defaultRounding = Content.Rounding.Radius(cornerRadius)
        defaultPlaceholder = Content.Placeholder.Color(WColor.Transparent)
        layoutParams = LayoutParams(MATCH_PARENT, MATCH_PARENT)
    }.also {
        it.onFailure = { _ -> handleFailure() }
        it.onFinalImageSet = { _ -> hidePlaceholderIfShown() }
    }

    private val placeholderViewDelegate = lazy {
        LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            layoutParams = LayoutParams(
                MATCH_PARENT,
                MATCH_PARENT
            )
            addView(placeholderIconView)
            addView(placeholderLabelView)
        }
    }
    private val placeholderView: LinearLayout by placeholderViewDelegate

    private val placeholderIconView: AppCompatImageView by lazy {
        AppCompatImageView(context).apply {
            scaleType = ImageView.ScaleType.CENTER_INSIDE
            layoutParams = LinearLayout.LayoutParams(noImageSize, noImageSize)
        }
    }

    private val placeholderLabelView: AppCompatTextView by lazy {
        AppCompatTextView(context).apply {
            text = LocaleController.getString("No Image")
            typeface = WFont.Balance.typeface
            gravity = Gravity.CENTER

            setTextSize(TypedValue.COMPLEX_UNIT_SP, 9f)

            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            TextViewCompat.setAutoSizeTextTypeWithDefaults(
                this,
                TextViewCompat.AUTO_SIZE_TEXT_TYPE_UNIFORM
            )
            TextViewCompat.setAutoSizeTextTypeUniformWithConfiguration(
                this,
                5,
                9,
                1,
                TypedValue.COMPLEX_UNIT_SP
            )

            layoutParams = LinearLayout.LayoutParams(
                WRAP_CONTENT,
                WRAP_CONTENT
            ).apply {
                gravity = Gravity.CENTER_HORIZONTAL
                topMargin = noImageLabelSpacing
                leftMargin = 2.dp
                rightMargin = 2.dp
            }
        }
    }

    init {
        addView(imageView)
        setRoundedOutline(cornerRadius)
    }

    /** Shows [imageUrl] over its preview [thumbnailUrl], or [fallbackUrl] when [imageUrl] is missing or fails to load */
    fun setNftImage(imageUrl: String?, thumbnailUrl: String? = null, fallbackUrl: String? = null) {
        val urls = listOfNotNull(imageUrl, fallbackUrl).filter { it.isNotEmpty() }.distinct()
        if (urls.isNotEmpty() && urls == this.urls && thumbnailUrl == this.thumbnailUrl) {
            retryIfFailed()
            return
        }
        this.urls = urls
        this.fallbackUrl = fallbackUrl?.takeIf { it != imageUrl }
        this.thumbnailUrl = thumbnailUrl
        if (urls.isNotEmpty()) {
            if (placeholderViewDelegate.isInitialized()) placeholderView.isVisible = false
            load(0)
        } else {
            imageView.clear()
            // After `clear`, which fails at once in a view on screen, and there is no URL to retry
            hasFailed = false
            showPlaceholder()
        }
    }

    private fun load(index: Int) {
        // The image view does not request the same URL again by itself
        if (hasFailed) imageView.clear()
        hasFailed = false
        urlIndex = index
        imageView.isVisible = true
        val url = urls[index]
        val decodeSize = if (url == fallbackUrl) FALLBACK_DECODE_SIZE else 0
        imageView.set(Content.ofUrl(url).copy(decodeSize = decodeSize), thumbnailUrl)
    }

    private fun handleFailure() {
        // `load` clears a failed image before the next request, and `clear` may report a failure too
        if (hasFailed) return
        if (urlIndex < urls.lastIndex) {
            load(urlIndex + 1)
        } else {
            hasFailed = true
            showPlaceholder()
        }
    }

    /** Loads the image again under the placeholder, which stays until the image comes */
    private fun retryIfFailed() {
        if (hasFailed) load(0)
    }

    override fun onDetachedFromWindow() {
        super.onDetachedFromWindow()
        WalletCore.unregisterObserver(this)
    }

    // When the view is attached or the app comes back, as a weak connection fails images without ever being lost
    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(visibility)
        if (visibility == VISIBLE) retryIfFailed()
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        if (walletEvent == WalletEvent.NetworkConnected) retryIfFailed()
    }

    private fun showPlaceholder() {
        imageView.isVisible = false
        val placeholder = placeholderView
        if (placeholder.parent == null) addView(placeholder)
        applyPlaceholderTheme()
        placeholder.isVisible = true
    }

    private fun applyPlaceholderTheme() {
        placeholderView.setBackgroundColor(WColor.SecondaryBackground.color)
        placeholderIconView.setImageResource(
            if (ThemeManager.isDark) {
                io.mywallet.app_air.icons.R.drawable.img_nft_no_image_dark
            } else {
                io.mywallet.app_air.icons.R.drawable.img_nft_no_image_light
            }
        )
        placeholderLabelView.setTextColor(WColor.SecondaryText.color)
    }

    private fun hidePlaceholderIfShown() {
        imageView.isVisible = true
        if (placeholderViewDelegate.isInitialized()) placeholderView.isVisible = false
    }

    fun setCornerRadius(radius: Float) {
        cornerRadius = radius
        setRoundedOutline(radius)
        imageView.defaultRounding = Content.Rounding.Radius(radius)
        imageView.hierarchy?.roundingParams = RoundingParams.fromCornersRadius(radius)
    }

    override fun updateTheme() {
        if (!placeholderViewDelegate.isInitialized()) return
        applyPlaceholderTheme()
    }
}
